// Intake router.
//
// Two eras coexist here:
//   1. LEGACY avenue-classifier intake at POST /  (pre-v2, kept alive so any
//      lingering integrations don't 404).
//   2. FOUNDATION SCORE pipeline (v2, Supabase-first with JSON fallback):
//        POST /foundation-score  — public submit from the intake pages
//        POST /foundation-score/:id/ingest — staff-only: add one to the
//                                  client's memory, once they've read it
//        POST /transcript        — admin-only: upload the finished report
//
// The v2 pipeline follows the same pattern as routes/waitlist.js:
// Supabase if SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set, otherwise
// JSON files under db/. Zero-downtime cutover.

const express = require("express");
const fs = require("fs");
const path = require("path");
const { ingestClientDocument, payloadToProse } = require("../utils/embed");
const router = express.Router();
const H = require("../utils/pylon-http");
const legacyLimit = H.limitPublic(12, 10 * H.MINUTE);
const scoreLimit = H.limitPublic(12, 10 * H.MINUTE);

const DB_DIR = path.join(__dirname, "..", "db");
const LEGACY_LOG = path.join(DB_DIR, "intake_submissions.json");
const CLIENTS_FILE = path.join(DB_DIR, "clients.json");
const FS_FILE = path.join(DB_DIR, "foundation_scores.json");

const VALID_VERTICALS = new Set(["personal-brand", "nonprofit", "authority"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_TIERS = new Set(["founding", "core", "premium"]);
const PILLAR_KEYS = [
  "brand_identity",
  "operational_health",
  "revenue_architecture",
  "content_credibility",
  "growth_readiness",
];

// ---- Supabase (lazy) ----
let supabase = null;
function getSupabase() {
  if (supabase !== null) return supabase;
  const url = (process.env.SUPABASE_URL || "").trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!url || !key) {
    console.error(
      `[intake] Supabase fallback: url_present=${!!url} key_present=${!!key}`
    );
    supabase = false;
    return false;
  }
  try {
    const { createClient } = require("@supabase/supabase-js");
    supabase = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    console.log(
      `[intake] using Supabase backend (url_host=${new URL(url).host})`
    );
    return supabase;
  } catch (e) {
    console.error("[intake] Supabase init failed:", e.message);
    supabase = false;
    return false;
  }
}

// ---- JSON helpers ----
function ensureFile(p) {
  if (!fs.existsSync(DB_DIR)) fs.mkdirSync(DB_DIR, { recursive: true });
  if (!fs.existsSync(p)) fs.writeFileSync(p, "[]", "utf8");
}
function readJson(p) {
  ensureFile(p);
  try {
    return JSON.parse(fs.readFileSync(p, "utf8") || "[]");
  } catch {
    return [];
  }
}
function writeJson(p, data) {
  fs.writeFileSync(p, JSON.stringify(data, null, 2), "utf8");
}
function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
function validEmail(s) {
  return typeof s === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
}
// Staff only. Being signed in is not enough: the email must be on ADMIN_EMAILS
// and the account must not be self-registered (utils/staff.js).
const { requireStaff: requireAdmin } = require("../utils/staff");

// =====================================================================
//  LEGACY: POST /  (avenue classifier intake, pre-v2)
// =====================================================================
router.post("/", legacyLimit, (req, res) => {
  try {
    const payload = req.body || {};
    if (!payload.avenue || !payload.avenue.primary) {
      return res.status(400).json({ error: "Malformed payload: missing avenue.primary" });
    }
    const record = {
      ...payload,
      received_at: new Date().toISOString(),
      ip: req.headers["x-forwarded-for"] || req.socket.remoteAddress,
      user_agent: req.headers["user-agent"] || "",
    };
    ensureFile(LEGACY_LOG);
    const list = readJson(LEGACY_LOG);
    list.push(record);
    writeJson(LEGACY_LOG, list);
    // Log an ID, not identity — no email in application logs.
    console.log(
      `[LEGACY INTAKE] ${record.received_at} · ${payload.avenue.primary} · #${list.length}`
    );
    res.json({ ok: true, id: list.length });
  } catch (err) {
    console.error("[LEGACY INTAKE] error:", err);
    res.status(500).json({ error: "Server error, please try again" });
  }
});

// Legacy submissions hold emails, IP addresses and user agents — staff only.
router.get("/", requireAdmin, (_req, res) => {
  res.json({ count: readJson(LEGACY_LOG).length, submissions: readJson(LEGACY_LOG) });
});

// =====================================================================
//  V2: POST /foundation-score
//  Body: { vertical, intake_version, payload, contact_email,
//          operator_name, business_name }
//
//  Public, and the email isn't verified, so it can start a client record but
//  never change one:
//    - when the email is already a client's, the client row stays exactly as
//      it is (name, vertical, tier, price, status); staff edit those
//    - the answers are saved for staff to read and stay out of the client's
//      memory, which the agents quote from, until staff add them with
//      POST /foundation-score/:id/ingest (below)
//    - the reply is the same for a new email and one on file, with no client
//      id, so the form can't be used to find out who is a client
// =====================================================================
router.post("/foundation-score", scoreLimit, async (req, res) => {
  const raw = req.body || {};
  const vertical = raw.vertical;
  const intake_version = (raw.intake_version || "v1").toString().slice(0, 20);
  const payload = raw.payload && typeof raw.payload === "object" ? raw.payload : null;
  const contact_email = (raw.contact_email || raw.email || "").toString().trim().toLowerCase();
  const operator_name = (raw.operator_name || raw.brand_name || "").toString().slice(0, 200);
  const business_name = (raw.business_name || "").toString().slice(0, 200);

  if (!VALID_VERTICALS.has(vertical))
    return res.status(400).json({ error: "invalid_vertical" });
  if (!validEmail(contact_email))
    return res.status(400).json({ error: "invalid_email" });
  if (!payload)
    return res.status(400).json({ error: "missing_payload" });

  const ip = req.headers["x-forwarded-for"] || req.socket.remoteAddress || null;
  const user_agent = (req.headers["user-agent"] || "").slice(0, 300);
  const sb = getSupabase();

  if (sb) {
    // A new email starts a client. Insert, not upsert: the unique email is
    // what tells a new client from one on file, even with two sent at once.
    let onFile = false;
    let { data: clientRow, error: cErr } = await sb
      .from("clients")
      .insert({
        email: contact_email,
        operator_name: operator_name || null,
        business_name: business_name || null,
        vertical,
        tier: "founding",
        monthly_price_usd: 99,
        status: "pilot",
      })
      .select("id")
      .single();
    if (cErr && cErr.code === "23505") {
      onFile = true;
      ({ data: clientRow, error: cErr } = await sb
        .from("clients")
        .select("id")
        .eq("email", contact_email)
        .single());
    }
    if (cErr || !clientRow) {
      console.error("[intake] client save error", cErr);
      return res.status(500).json({ error: "storage_error" });
    }

    // Insert foundation_score
    const { data: fsRow, error: fErr } = await sb
      .from("foundation_scores")
      .insert({
        client_id: clientRow.id,
        vertical,
        intake_payload: payload,
        intake_version,
      })
      .select()
      .single();
    if (fErr) {
      console.error("[intake] foundation_score insert error", fErr);
      return res.status(500).json({ error: "storage_error" });
    }

    console.log(
      `[INTAKE v2] Supabase · ${vertical} · ${contact_email} · fs=${fsRow.id}${onFile ? " · client on file" : ""} · held out of memory for staff`
    );

    return res.json({ ok: true, foundation_score_id: fsRow.id });
  }

  // ---- JSON fallback ----
  const clients = readJson(CLIENTS_FILE);
  let client = clients.find((c) => c.email === contact_email);
  const now = new Date().toISOString();
  // Same rule as above: a client already on file is left as it is.
  if (!client) {
    client = {
      id: newId(),
      email: contact_email,
      operator_name: operator_name || null,
      business_name: business_name || null,
      vertical,
      tier: "founding",
      monthly_price_usd: 99,
      status: "pilot",
      created_at: now,
      updated_at: now,
    };
    clients.push(client);
    writeJson(CLIENTS_FILE, clients);
  }

  const scores = readJson(FS_FILE);
  const fs_entry = {
    id: newId(),
    client_id: client.id,
    vertical,
    intake_payload: payload,
    intake_version,
    submitted_at: now,
    pillar_scores: null,
    transcript_url: null,
    transcript_delivered_at: null,
    proposal_tier: null,
    proposal_url: null,
    ip,
    user_agent,
  };
  scores.push(fs_entry);
  writeJson(FS_FILE, scores);

  console.log(
    `[INTAKE v2] JSON · ${vertical} · ${contact_email} · fs=${fs_entry.id}`
  );
  res.json({ ok: true, foundation_score_id: fs_entry.id });
});

// =====================================================================
//  V2: POST /foundation-score/:id/ingest  (staff only)
//  Staff have read this score and it's really the client's: add it to the
//  client's memory, where the agents can quote it. Once per score.
// =====================================================================
router.post("/foundation-score/:id/ingest", requireAdmin, async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(404).json({ error: "not_found" });
  const sb = getSupabase();
  if (!sb) return res.status(503).json({ error: "supabase_unavailable" });
  try {
    const { data: score, error } = await sb
      .from("foundation_scores")
      .select("id,client_id,vertical,intake_payload,intake_version")
      .eq("id", req.params.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!score) return res.status(404).json({ error: "not_found" });
    if (!score.client_id) return res.status(409).json({ error: "no_client" });

    const { data: added, error: aErr } = await sb
      .from("client_documents")
      .select("id")
      .eq("source_type", "foundation_score")
      .eq("source_ref", score.id)
      .limit(1);
    if (aErr) throw new Error(aErr.message);
    if (added.length) return res.status(409).json({ error: "already_added", document_id: added[0].id });

    const { data: client, error: cErr } = await sb
      .from("clients")
      .select("business_name,operator_name,email")
      .eq("id", score.client_id)
      .single();
    if (cErr) throw new Error(cErr.message);

    const r = await ingestClientDocument(sb, {
      client_id: score.client_id,
      source_type: "foundation_score",
      source_ref: score.id,
      title: `Foundation Score intake — ${client.business_name || client.operator_name || client.email}`,
      content:
        `Vertical: ${score.vertical}\n` +
        `Operator: ${client.operator_name || "n/a"}\n` +
        `Business: ${client.business_name || "n/a"}\n\n` +
        payloadToProse(score.intake_payload),
      metadata: { vertical: score.vertical, intake_version: score.intake_version, approved_by: req.session.userEmail },
    });
    console.log(`[RAG] ingest fs=${score.id} → ${r.ok ? `${r.chunks} chunks` : `FAIL ${r.error}`}`);
    // Saved but not searchable yet: POST /api/rag/backfill finishes the job.
    if (!r.ok) return res.status(502).json(r);
    res.json(r);
  } catch (e) {
    console.error("[intake] ingest failed:", e.message);
    res.status(500).json({ error: "storage_error" });
  }
});

// =====================================================================
//  V2: POST /transcript  (admin-only)
//  Body: { foundation_score_id, transcript_url, pillar_scores,
//          proposal_tier, proposal_url }
// =====================================================================
router.post("/transcript", requireAdmin, async (req, res) => {
  const {
    foundation_score_id,
    transcript_url,
    pillar_scores,
    proposal_tier,
    proposal_url,
  } = req.body || {};

  if (!foundation_score_id)
    return res.status(400).json({ error: "missing_foundation_score_id" });
  if (transcript_url && typeof transcript_url !== "string")
    return res.status(400).json({ error: "invalid_transcript_url" });
  if (proposal_tier && !VALID_TIERS.has(proposal_tier))
    return res.status(400).json({ error: "invalid_proposal_tier" });

  const cleanedScores = {};
  if (pillar_scores && typeof pillar_scores === "object") {
    for (const k of PILLAR_KEYS) {
      const v = Number(pillar_scores[k]);
      if (Number.isFinite(v) && v >= 0 && v <= 100) cleanedScores[k] = v;
    }
  }

  const patch = {};
  if (transcript_url) {
    patch.transcript_url = transcript_url;
    patch.transcript_delivered_at = new Date().toISOString();
  }
  if (Object.keys(cleanedScores).length) patch.pillar_scores = cleanedScores;
  if (proposal_tier) patch.proposal_tier = proposal_tier;
  if (proposal_url) patch.proposal_url = proposal_url;

  if (Object.keys(patch).length === 0)
    return res.status(400).json({ error: "no_changes" });

  const sb = getSupabase();
  if (sb) {
    const { data, error } = await sb
      .from("foundation_scores")
      .update(patch)
      .eq("id", foundation_score_id)
      .select()
      .single();
    if (error) return res.status(500).json({ error: "storage_error" });
    return res.json({ ok: true, foundation_score: data });
  }
  const scores = readJson(FS_FILE);
  const i = scores.findIndex((r) => r.id === foundation_score_id);
  if (i < 0) return res.status(404).json({ error: "not_found" });
  scores[i] = { ...scores[i], ...patch };
  writeJson(FS_FILE, scores);
  res.json({ ok: true, foundation_score: scores[i] });
});

module.exports = router;
