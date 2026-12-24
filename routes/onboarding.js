// Onboarding intake router — the unified front door for the whole TOJ /
// Subject ecosystem: athletes, coaches/trainers, and branch partners.
//
// Why this exists alongside routes/intake.js:
//   routes/intake.js is the BUSINESS foundation-score pipeline (operators →
//   clients table). This router onboards PEOPLE (athletes, coaches) and BRANCH
//   partners, many of them minors, into a dedicated onboarding_intakes table
//   with the child-safety consent gate as a first-class concern.
//
// Pattern matches waitlist.js / admin.js: Supabase if SUPABASE_URL +
// SUPABASE_SERVICE_ROLE_KEY are set, else JSON fallback under db/. Zero-
// downtime cutover. Migration: db/migrations/009_onboarding_intakes.sql.
//
// Endpoints:
//   POST /                 public submit from any intake front-end
//   GET  /list             admin — the Intake CRM table
//   GET  /stats            admin — the CRM rollup cards
//   PATCH /:id             admin — status / assigned_agent / consent updates
//   POST /:id/ingest       admin — add one intake to the agents' memory
//   POST /:id/consent-link admin — make the guardian's one-time consent link
//   GET, POST /consent/:token   public — what that link opens
//
// CHILD-SAFETY (load-bearing — do not weaken without the data-handling review):
//   * A minor's intake may be STORED (Supabase is the private store, outside
//     git) but is NEVER embedded to the agent RAG (client_documents /
//     client_embeddings) unless guardian consent is c3+ (named-internal or
//     named-public). Below that, the row sits in the CRM for a human to work,
//     and nothing about the minor reaches an agent.
//   * Nobody's intake is embedded by itself, an adult's or a minor's, and not
//     when a guardian grants consent either: the form is public and says only
//     what someone typed. Staff read it, then add it (POST /:id/ingest), and
//     the consent rule above is checked again at that moment.
//   * consent_status starts 'pending' for minors, 'not_required' for adults.

const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { ingestOnce, payloadToProse } = require("../utils/embed");
const mailer = require("../utils/mailer");
const push = require("../utils/push");

const router = express.Router();
const H = require("../utils/pylon-http");
// Higher than the other forms: at an event, many families send this one from
// the same Wi-Fi.
const formLimit = H.limitPublic(60, 10 * H.MINUTE);

const DB_DIR = path.join(__dirname, "..", "db");
const FILE = path.join(DB_DIR, "onboarding_intakes.json");

const VALID_AUDIENCES = new Set([
  "athlete",
  "coach",
  "branch",
  "business",
  "creator",
]);
const VALID_BRANCHES = new Set([
  "subject-medias",
  "subject-report",
  "subject-skillz",
  "coached-by-hooks",
  "sportsclippers",
  "optimum-grading",
  "pylon",
  "trail-of-joy",
]);
// SportsClippers replaced Flippa Highlights as the marketplace in Oct 2026.
// Old forms and saved links may still send the old value: accept it, store it
// under the new one, and match old rows when filtering. Migration
// 023_sportsclippers_branch.sql moves existing rows.
const LEGACY_BRANCHES = { "flippa-highlights": "sportsclippers" };
function normalizeBranch(value) {
  if (value === undefined || value === null || value === "") return null;
  const v = value.toString();
  return LEGACY_BRANCHES[v] || v;
}
// Every stored value that means this branch, old names included.
function branchesFor(branch) {
  const legacy = Object.keys(LEGACY_BRANCHES).filter(
    (k) => LEGACY_BRANCHES[k] === branch
  );
  return [branch, ...legacy];
}
const VALID_STATUS = new Set([
  "new",
  "reviewing",
  "contacted",
  "onboarding",
  "active",
  "declined",
]);
const VALID_CONSENT_LEVEL = new Set(["c0", "c1", "c2", "c3", "c4"]);
const VALID_CONSENT_STATUS = new Set([
  "not_required",
  "pending",
  "granted",
  "revoked",
]);

// Consent levels at which a minor's identifying intake may be embedded to the
// agent RAG. c3 = named-internal, c4 = named-public. c0-c2 never embed.
const EMBED_OK_MINOR_LEVELS = new Set(["c3", "c4"]);

// Payload keys never embedded to the agent RAG (see ingestIntakeRow).
const CONTACT_KEYS = /^contact_/;

// ---- Supabase (lazy) ----
let supabase = null;
function getSupabase() {
  if (supabase !== null) return supabase;
  const url = (process.env.SUPABASE_URL || "").trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!url || !key) {
    supabase = false;
    return false;
  }
  try {
    const { createClient } = require("@supabase/supabase-js");
    supabase = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    console.log("[onboarding] using Supabase backend");
    return supabase;
  } catch (e) {
    console.error("[onboarding] Supabase init failed:", e.message);
    supabase = false;
    return false;
  }
}

// ---- JSON helpers ----
function ensureFile() {
  if (!fs.existsSync(DB_DIR)) fs.mkdirSync(DB_DIR, { recursive: true });
  if (!fs.existsSync(FILE)) fs.writeFileSync(FILE, "[]", "utf8");
}
function loadJson() {
  ensureFile();
  try {
    return JSON.parse(fs.readFileSync(FILE, "utf8") || "[]");
  } catch {
    return [];
  }
}
function saveJson(list) {
  fs.writeFileSync(FILE, JSON.stringify(list, null, 2), "utf8");
}
function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
function validEmail(s) {
  return typeof s === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
}
// Staff only. Being signed in is not enough: the email must be on ADMIN_EMAILS
// and the account must not be self-registered (utils/staff.js).
const { requireStaff: requireAdmin, staffEmails } = require("../utils/staff");

// TOJ's own requests (the Business page, 3 free ideas, the campaign intake)
// tell staff by push and email that one came in. The push is fixed words. The
// email carries the answers, never for a minor. At most 20 an hour, so a busy
// form can't use up the day's mail; the row is in the Intake CRM either way.
// Never throws.
const ALERT_FOR = { "business-v1": "New business request", "ideas-v1": "Someone asked for 3 free ideas", "campaign-v1": "New campaign intake" };
let alerts = [];
function alertStaff(row) {
  try {
    const title = ALERT_FOR[row.intake_version];
    if (!title || row.audience !== "business" || row.branch !== "trail-of-joy" || row.is_minor) return false;
    const now = Date.now();
    alerts = alerts.filter((t) => now - t < 60 * H.MINUTE);
    if (alerts.length >= 20) return false;
    alerts.push(now);
    const to = [...staffEmails()];
    if (!to.length) return false;
    push.notifySoon(to, { title, body: "It's in the Intake CRM.", url: "/admin/intake-crm.html", tag: `onboarding-${row.id}` });
    const flat = (v) => (typeof v === "string" ? v : JSON.stringify(v)).replace(/\s+/g, " ").slice(0, 1500);
    const lines = Object.entries(row.payload || {})
      .filter(([, v]) => v !== null && v !== "")
      .slice(0, 60)
      .map(([k, v]) => `${k.replace(/_/g, " ").slice(0, 60)}: ${flat(v)}`);
    const text = [title, "", `Email: ${row.contact_email || "none"}`, `Phone: ${row.contact_phone || "none"}`, "", ...lines, "", "Someone typed this into a public form. Check it before you act on it."].join("\n");
    mailer
      .sendMail({ to, subject: title, text, pool: "other" })
      .then((r) => { if (!r.sent) console.warn(`[onboarding] alert email not sent (${r.reason})`); })
      .catch((e) => console.warn("[onboarding] alert email failed:", mailer.errorCode(e)));
    return true;
  } catch (e) {
    console.warn("[onboarding] alert failed:", e && e.message);
    return false;
  }
}

// A guardian's link is a key to a minor's consent, so only its hash is kept
// (migration 057) and the link itself is shown once, to the staff who made it.
const hashToken = (token) => crypto.createHash("sha256").update(token, "utf8").digest("hex");

// A row as the CRM gets it: whether a link is out, never the token or its hash.
function forStaff({ consent_token, consent_token_hash, ...row }) {
  return { ...row, consent_link: !!consent_token_hash };
}

// May staff add this row to the agents' memory? A minor's only with consent
// granted at c3 or c4; nobody's once consent is taken back.
function mayEmbed(row) {
  if (row.consent_status === "revoked") return false;
  return !row.is_minor || (row.consent_status === "granted" && EMBED_OK_MINOR_LEVELS.has(row.consent_level));
}

// Embed an intake row into the agent RAG, for POST /:id/ingest only (mayEmbed
// is checked there). Only c4 puts a minor's name into the vector store.
function ingestIntakeRow(sb, row, by) {
  const publicNamed = row.is_minor && row.consent_level === "c4";
  const nameLine =
    !row.is_minor || publicNamed ? `Subject: ${row.subject_name || "n/a"}\n` : "";
  // Contact details stay in the CRM row; agents get the answers, not how to
  // reach the person (contact_name, contact_role, contact_method, ...).
  const prose =
    `Audience: ${row.audience}\n` +
    (row.branch ? `Branch: ${row.branch}\n` : "") +
    nameLine +
    payloadToProse(row.payload || {}, { omit: CONTACT_KEYS });
  return ingestOnce(sb, {
    client_id: row.id, // client_documents.client_id doubles as the intake scope id
    source_type: "onboarding_intake",
    source_ref: row.id,
    title: `Onboarding intake — ${row.audience}${row.branch ? " · " + row.branch : ""}`,
    content: prose,
    metadata: {
      audience: row.audience,
      branch: row.branch,
      intake_version: row.intake_version,
      is_minor: row.is_minor,
      approved_by: by,
    },
  });
}

// The consent_status a new row starts with, given the minor flag + level.
function resolveConsent(isMinor, level) {
  if (!isMinor) return "not_required";
  // c0/c1/c2/none → stored, worked by a human, never sent to an agent.
  // c3 / c4 — guardian has granted named use.
  return level && EMBED_OK_MINOR_LEVELS.has(level) ? "granted" : "pending";
}

// =====================================================================
//  POST /  — public submit
//  Body: {
//    audience, branch?, subject_name?, is_minor?,
//    contact_email, contact_phone?,
//    guardian_name?, guardian_email?, consent_level?,
//    payload{}, intake_version?, source?
//  }
// =====================================================================
router.post("/", formLimit, async (req, res) => {
  const raw = req.body || {};

  const audience = (raw.audience || "").toString();
  if (!VALID_AUDIENCES.has(audience))
    return res.status(400).json({ error: "invalid_audience" });

  const branch = normalizeBranch(raw.branch);
  if (branch && !VALID_BRANCHES.has(branch))
    return res.status(400).json({ error: "invalid_branch" });

  const is_minor = raw.is_minor === true || raw.is_minor === "true";
  const subject_name = (raw.subject_name || "").toString().slice(0, 200) || null;
  const contact_email = (raw.contact_email || raw.email || "")
    .toString()
    .trim()
    .toLowerCase();
  const contact_phone = (raw.contact_phone || "").toString().slice(0, 40) || null;
  const guardian_name =
    (raw.guardian_name || "").toString().slice(0, 200) || null;
  const guardian_email = (raw.guardian_email || "")
    .toString()
    .trim()
    .toLowerCase();
  const consent_level =
    raw.consent_level && VALID_CONSENT_LEVEL.has(raw.consent_level)
      ? raw.consent_level
      : null;
  const payload =
    raw.payload && typeof raw.payload === "object" ? raw.payload : {};
  const intake_version = (raw.intake_version || "v1").toString().slice(0, 20);
  const source = (raw.source || "").toString().slice(0, 200) || null;

  // A reachable adult email is required. For a minor that's the guardian.
  const reachable = is_minor ? guardian_email || contact_email : contact_email;
  if (!validEmail(reachable))
    return res
      .status(400)
      .json({ error: is_minor ? "invalid_guardian_email" : "invalid_email" });

  // Child-safety gate.
  if (is_minor && !guardian_email) {
    return res.status(400).json({ error: "guardian_email_required_for_minor" });
  }
  const consent_status = resolveConsent(is_minor, consent_level);

  const ip = req.headers["x-forwarded-for"] || req.socket.remoteAddress || null;
  const user_agent = (req.headers["user-agent"] || "").slice(0, 300);
  const now = new Date().toISOString();

  const record = {
    audience,
    branch,
    subject_name,
    is_minor,
    contact_email: contact_email || null,
    contact_phone,
    guardian_name,
    guardian_email: guardian_email || null,
    consent_level,
    consent_status,
    payload,
    intake_version,
    status: "new",
    assigned_agent: null,
    embedded: false,
    source,
    ip: typeof ip === "string" ? ip.slice(0, 100) : null,
    user_agent,
  };

  const sb = getSupabase();

  if (sb) {
    const { data, error } = await sb
      .from("onboarding_intakes")
      .insert(record)
      .select()
      .single();
    if (error) {
      console.error("[onboarding] insert error", error);
      return res.status(500).json({ error: "storage_error" });
    }
    console.log(
      `[ONBOARDING] Supabase · ${audience}${branch ? "/" + branch : ""} · minor=${is_minor} · consent=${consent_status} · id=${data.id}`
    );
    alertStaff(data);
    // embedded_queued stays in the reply for the sites that post here; it's
    // always false now (staff add an intake to memory).
    return res.json({
      ok: true,
      id: data.id,
      consent_status,
      embedded_queued: false,
    });
  }

  // ---- JSON fallback ----
  const list = loadJson();
  const entry = { id: newId(), ...record, created_at: now, updated_at: now };
  list.push(entry);
  saveJson(list);
  console.log(
    `[ONBOARDING] JSON · ${audience}${branch ? "/" + branch : ""} · minor=${is_minor} · consent=${consent_status} · id=${entry.id}`
  );
  return res.json({
    ok: true,
    id: entry.id,
    consent_status,
    embedded_queued: false,
  });
});

// =====================================================================
//  GET /list  (admin) — the Intake CRM
//  Query: audience?, branch?, status?, consent?, limit?
// =====================================================================
router.get("/list", requireAdmin, async (req, res) => {
  const { audience, status, consent } = req.query;
  const branch = normalizeBranch(req.query.branch);
  const limit = Math.min(parseInt(req.query.limit || "500", 10) || 500, 2000);

  const sb = getSupabase();
  if (sb) {
    let q = sb
      .from("onboarding_intakes")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(limit);
    if (audience && VALID_AUDIENCES.has(audience)) q = q.eq("audience", audience);
    if (branch && VALID_BRANCHES.has(branch))
      q = q.in("branch", branchesFor(branch));
    if (status && VALID_STATUS.has(status)) q = q.eq("status", status);
    if (consent && VALID_CONSENT_STATUS.has(consent))
      q = q.eq("consent_status", consent);
    const { data, error } = await q;
    if (error) return res.status(500).json({ error: "storage_error" });
    return res.json({ entries: data.map(forStaff), backend: "supabase" });
  }

  let list = loadJson().slice().reverse();
  if (audience) list = list.filter((r) => r.audience === audience);
  if (branch) list = list.filter((r) => normalizeBranch(r.branch) === branch);
  if (status) list = list.filter((r) => r.status === status);
  if (consent) list = list.filter((r) => r.consent_status === consent);
  res.json({ entries: list.slice(0, limit).map(forStaff), backend: "json" });
});

// =====================================================================
//  GET /stats  (admin) — rollup for the CRM cards
// =====================================================================
router.get("/stats", requireAdmin, async (_req, res) => {
  const sb = getSupabase();
  let rows = [];
  let backend = "json";
  if (sb) {
    backend = "supabase";
    const { data, error } = await sb
      .from("onboarding_intakes")
      .select("audience, branch, status, consent_status, is_minor, created_at");
    if (error) return res.status(500).json({ error: "storage_error" });
    rows = data || [];
  } else {
    rows = loadJson();
  }
  const tally = (key, norm = (v) => v) =>
    rows.reduce((acc, r) => {
      const k = norm(r[key]) || "unknown";
      acc[k] = (acc[k] || 0) + 1;
      return acc;
    }, {});
  res.json({
    backend,
    total: rows.length,
    minors: rows.filter((r) => r.is_minor).length,
    consent_pending: rows.filter(
      (r) => r.is_minor && r.consent_status === "pending"
    ).length,
    byAudience: tally("audience"),
    byBranch: tally("branch", normalizeBranch),
    byStatus: tally("status"),
    byConsent: tally("consent_status"),
  });
});

// =====================================================================
//  PATCH /:id  (admin) — advance the pipeline / assign an agent / consent
// =====================================================================
router.patch("/:id", requireAdmin, async (req, res) => {
  const id = req.params.id;
  const patch = {};
  const body = req.body || {};
  if ("status" in body) {
    if (!VALID_STATUS.has(body.status))
      return res.status(400).json({ error: "invalid_status" });
    patch.status = body.status;
  }
  if ("assigned_agent" in body)
    patch.assigned_agent = body.assigned_agent
      ? String(body.assigned_agent).slice(0, 120)
      : null;
  if ("consent_level" in body) {
    if (body.consent_level && !VALID_CONSENT_LEVEL.has(body.consent_level))
      return res.status(400).json({ error: "invalid_consent_level" });
    patch.consent_level = body.consent_level || null;
  }
  if ("consent_status" in body) {
    if (!VALID_CONSENT_STATUS.has(body.consent_status))
      return res.status(400).json({ error: "invalid_consent_status" });
    patch.consent_status = body.consent_status;
  }
  if (Object.keys(patch).length === 0)
    return res.status(400).json({ error: "no_changes" });

  const sb = getSupabase();
  if (sb) {
    const { data, error } = await sb
      .from("onboarding_intakes")
      .update(patch)
      .eq("id", id)
      .select()
      .single();
    if (error) return res.status(500).json({ error: "storage_error" });
    return res.json({ ok: true, entry: forStaff(data) });
  }
  const list = loadJson();
  const i = list.findIndex((r) => r.id === id);
  if (i < 0) return res.status(404).json({ error: "not_found" });
  list[i] = { ...list[i], ...patch, updated_at: new Date().toISOString() };
  saveJson(list);
  res.json({ ok: true, entry: forStaff(list[i]) });
});

// =====================================================================
//  POST /:id/ingest  (admin) — staff have read this intake: add it to the
//  memory the agents read when they're opened on it. Once per intake.
// =====================================================================
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
router.post("/:id/ingest", requireAdmin, async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(404).json({ error: "not_found" });
  const sb = getSupabase();
  if (!sb) return res.status(503).json({ error: "supabase_unavailable" });
  try {
    const { data: row, error } = await sb.from("onboarding_intakes").select("*").eq("id", req.params.id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) return res.status(404).json({ error: "not_found" });
    if (!mayEmbed(row)) return res.status(409).json({ error: "consent_needed" });

    const r = await ingestIntakeRow(sb, row, req.session.userEmail);
    console.log(`[onboarding][RAG] ${row.id} → ${r.ok ? `${r.chunks} chunks` : `FAIL ${r.error}`}`);
    // Added before counts as added: the row's mark may have been missed then.
    if (!r.ok && r.error !== "already_added") return res.status(502).json(r);
    const { data: entry, error: uErr } = await sb.from("onboarding_intakes").update({ embedded: true }).eq("id", row.id).select().single();
    if (uErr) throw new Error(uErr.message);
    res.json({ ok: true, entry: forStaff(entry) });
  } catch (e) {
    console.error("[onboarding] ingest failed:", e.message);
    res.status(500).json({ error: "storage_error" });
  }
});

// =====================================================================
//  POST /:id/consent-link  (admin) — make the link a guardian opens to give
//  consent. It comes back this once; making another replaces it.
// =====================================================================
router.post("/:id/consent-link", requireAdmin, async (req, res) => {
  const id = req.params.id;
  const token = crypto.randomBytes(24).toString("hex");
  const patch = { consent_token_hash: hashToken(token) };
  const link = "/consent.html?token=" + token;
  // Only a minor still waiting on a guardian has a use for one.
  const none = () => res.status(409).json({ error: "no_consent_needed" });
  res.set("Cache-Control", "no-store");

  const sb = getSupabase();
  if (sb) {
    if (!UUID.test(id)) return res.status(404).json({ error: "not_found" });
    const { data, error } = await sb
      .from("onboarding_intakes")
      .update(patch)
      .eq("id", id)
      .eq("is_minor", true)
      .eq("consent_status", "pending")
      .select()
      .maybeSingle();
    if (error) {
      console.error("[onboarding] consent link failed:", error.message);
      return res.status(500).json({ error: "storage_error" });
    }
    if (!data) return none();
    return res.json({ ok: true, link, entry: forStaff(data) });
  }
  const list = loadJson();
  const i = list.findIndex((r) => r.id === id);
  if (i < 0) return res.status(404).json({ error: "not_found" });
  if (!list[i].is_minor || list[i].consent_status !== "pending") return none();
  list[i] = { ...list[i], ...patch, updated_at: new Date().toISOString() };
  saveJson(list);
  res.json({ ok: true, link, entry: forStaff(list[i]) });
});

// =====================================================================
//  Guardian consent — PUBLIC, token-gated (no admin session).
//  Staff make the link (above) and send it to the guardian.
//  GET  /consent/:token  → minimal summary for the consent page
//  POST /consent/:token  → guardian grants a visibility level (c1/c3/c4)
// =====================================================================
router.get("/consent/:token", async (req, res) => {
  const token = String(req.params.token || "");
  if (token.length < 20) return res.status(400).json({ error: "bad_token" });
  const sb = getSupabase();
  let row = null;
  if (sb) {
    const { data } = await sb
      .from("onboarding_intakes")
      .select("id,audience,branch,subject_name,is_minor,consent_status,consent_level")
      .eq("consent_token_hash", hashToken(token))
      .maybeSingle();
    row = data || null;
  } else {
    row = loadJson().find((r) => r.consent_token_hash === hashToken(token)) || null;
  }
  if (!row) return res.status(404).json({ error: "not_found" });
  // First name only — minimize PII exposed on a public page.
  const first = (row.subject_name || "").trim().split(/\s+/)[0] || "the athlete";
  res.json({
    ok: true,
    athlete_first_name: first,
    audience: row.audience,
    branch: row.branch,
    already: row.consent_status === "granted",
  });
});

router.post("/consent/:token", async (req, res) => {
  const token = String(req.params.token || "");
  if (token.length < 20) return res.status(400).json({ error: "bad_token" });
  const level = req.body && req.body.consent_level;
  // The guardian chooses Private (c1), Coach-facing (c3), or Public (c4).
  if (!["c1", "c3", "c4"].includes(level))
    return res.status(400).json({ error: "invalid_consent_level" });
  const guardian_name =
    (req.body && req.body.guardian_name ? String(req.body.guardian_name) : "").slice(0, 200) || null;

  const patch = {
    consent_level: level,
    consent_status: "granted",
    consent_token_hash: null, // one-time: burn the token after use
  };
  if (guardian_name) patch.guardian_name = guardian_name;

  const sb = getSupabase();
  if (sb) {
    const { data, error } = await sb
      .from("onboarding_intakes")
      .update(patch)
      .eq("consent_token_hash", hashToken(token))
      .select()
      .single();
    if (error || !data) return res.status(404).json({ error: "not_found" });
    return res.json({ ok: true, consent_level: level, embedded_queued: false });
  }
  const list = loadJson();
  const i = list.findIndex((r) => r.consent_token_hash === hashToken(token));
  if (i < 0) return res.status(404).json({ error: "not_found" });
  list[i] = { ...list[i], ...patch, updated_at: new Date().toISOString() };
  saveJson(list);
  res.json({ ok: true, consent_level: level, embedded_queued: false });
});

// Test hooks (same pattern as routes/campaign.js and routes/studio-agents.js).
router._normalizeBranch = normalizeBranch;
router._branchesFor = branchesFor;
router._VALID_BRANCHES = VALID_BRANCHES;
router._alertStaff = alertStaff;

module.exports = router;
