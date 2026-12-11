// The Action Queue API (migration 047; the rules are in utils/action-queue.js).
// Staff only. The page reads everything in one call and makes three kinds of
// change: a decision on one item, approving a batch of low-risk items, and the
// autonomy switches. Agents write items, results, the log and the brief
// straight to the database, never through here (docs/action-queue.md).
//
//   GET  /api/action-queue                     items, brief, log, settings
//   POST /api/action-queue/items/:id/decide    { status, note }
//   POST /api/action-queue/bulk-approve        { ids }
//   POST /api/action-queue/settings            { scoutFollowups, ..., moneyLimit }
//
// Writes take JSON only, and each change is made only if the item is still
// as the page saw it (two tabs can't both decide the same item).

const express = require("express");
const { getSupabase } = require("../utils/supabase");
const { requireStaff } = require("../utils/staff");
const Q = require("../utils/action-queue");

const router = express.Router();
router.use(requireStaff);

const DECIDED_SHOWN = 40;
const LOG_DAYS = 7;
const LOG_SHOWN = 60;
const BULK_MAX = 100;

const who = (req) => String(req.session.userEmail || "").trim().toLowerCase();
const unavailable = (res) => res.status(503).json({ error: "storage_unavailable" });

function jsonOnly(req, res, next) {
  if (!req.is("application/json")) return res.status(415).json({ error: "json_only" });
  next();
}

router.get("/", async (_req, res) => {
  const sb = getSupabase();
  if (!sb) return unavailable(res);
  const since = Q.addDays(Q.easternDay(), -(LOG_DAYS - 1));
  const [waiting, decided, brief, log, settings] = await Promise.all([
    sb.from("action_queue").select("*").eq("status", "waiting").order("created_at", { ascending: false }).limit(500),
    sb.from("action_queue").select("*").neq("status", "waiting").order("updated_at", { ascending: false }).limit(DECIDED_SHOWN),
    sb.from("action_briefs").select("*").order("at", { ascending: false }).limit(1),
    sb.from("action_log").select("*").gte("day", since).order("at", { ascending: false }).limit(LOG_SHOWN),
    sb.from("action_settings").select("*").in("key", ["autonomy", "agent"]),
  ]);
  if ([waiting, decided, brief, log, settings].some((r) => r.error)) return unavailable(res);
  const byKey = Object.fromEntries((settings.data || []).map((s) => [s.key, s.value]));
  const b = (brief.data || [])[0] || null;
  res.json({
    items: [...(waiting.data || []), ...(decided.data || [])].map(Q.toItem),
    brief: b ? { run: b.run, at: b.at, headline: b.headline || null, lines: Array.isArray(b.lines) ? b.lines.slice(0, 40) : [] } : null,
    log: (log.data || []).map((e) => ({ at: e.at, day: e.day, area: e.area, what: e.what })),
    settings: { ...Q.DEFAULTS, ...(byKey.autonomy || {}) },
    agent: byKey.agent || null,
    switches: Q.SETTINGS,
    bulkIds: (waiting.data || []).filter(Q.canBulk).map((r) => r.id),
  });
});

router.post("/items/:id/decide", jsonOnly, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(404).json({ error: "not_found" });
  const sb = getSupabase();
  if (!sb) return unavailable(res);
  const { data: row, error } = await sb.from("action_queue").select("*").eq("id", id).maybeSingle();
  if (error) return unavailable(res);
  if (!row) return res.status(404).json({ error: "not_found" });
  const d = Q.decision(row, req.body, who(req));
  if (d.error) return res.status(d.code).json({ error: d.error });
  // Only if no one else changed it in between.
  const upd = await sb.from("action_queue").update(d.patch).eq("id", id).eq("status", d.from).select().maybeSingle();
  if (upd.error) return unavailable(res);
  if (!upd.data) return res.status(409).json({ error: "changed" });
  res.json({ item: Q.toItem(upd.data) });
});

router.post("/bulk-approve", jsonOnly, async (req, res) => {
  const ids = req.body && req.body.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > BULK_MAX || !ids.every((x) => Number.isSafeInteger(x) && x > 0))
    return res.status(400).json({ error: "invalid_ids" });
  const sb = getSupabase();
  if (!sb) return unavailable(res);
  const { data: rows, error } = await sb.from("action_queue").select("*").in("id", [...new Set(ids)]);
  if (error) return unavailable(res);
  const now = new Date().toISOString();
  const approved = [];
  const skipped = [];
  for (const r of rows || []) {
    // Only the low-risk kind; the rest still need a look one at a time.
    if (!Q.canBulk(r)) { skipped.push(r.id); continue; }
    const upd = await sb.from("action_queue")
      .update({ status: "approved", decided_at: now, decided_by: who(req), note: null })
      .eq("id", r.id).eq("status", "waiting").select().maybeSingle();
    if (upd.error) return unavailable(res);
    if (upd.data) approved.push(upd.data.id); else skipped.push(r.id);
  }
  res.json({ approved, skipped });
});

router.post("/settings", jsonOnly, async (req, res) => {
  const sb = getSupabase();
  if (!sb) return unavailable(res);
  const { data: cur, error } = await sb.from("action_settings").select("*").eq("key", "autonomy").maybeSingle();
  if (error) return unavailable(res);
  const s = Q.settingsAfter(cur ? cur.value : null, req.body, who(req));
  if (s.error) return res.status(400).json({ error: s.error });
  const up = await sb.from("action_settings").upsert({ key: "autonomy", value: s.value, updated_by: who(req) }, { onConflict: "key" }).select().single();
  if (up.error) return unavailable(res);
  res.json({ settings: { ...Q.DEFAULTS, ...up.data.value } });
});

module.exports = router;
