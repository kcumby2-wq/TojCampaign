// Kyron's Action Queue in the TOJ app (migration 047; the rules are in
// utils/cos-queue.js, the screens in public/app/queue.js, the agents' side in
// docs/cos-queue.md). Owner only: the queue holds money, legal and consent
// items, so a team role never opens it.
//
//   GET  /api/cos-queue                 the open items, in the screen's
//                                       sections, with when the copy was made
//   GET  /api/cos-queue/:ask            one item and its last taps
//   POST /api/cos-queue/:ask/decision   { decision, note?, until? }
//                                       yes | no | park | back | done | change
//   POST /api/cos-queue/:ask/withdraw   take back a tap no run has carried yet
//
// The Chief of Staff runs write cos_queue and carry each tap into the Action
// Queue. A tap records Kyron's decision; it never sends, spends, merges,
// deletes or touches consent by itself. An item marked chat_yes still needs
// "yes ASK-n" in chat (the SOP's hard rule 7).

"use strict";

const express = require("express");
const Q = require("../utils/cos-queue");
const { requireStaff } = require("../utils/staff");
const { getSupabase } = require("../utils/supabase");

const router = express.Router();
router.use(requireStaff);

const safe = (fn) => (req, res, next) =>
  Promise.resolve()
    .then(() => fn(req, res, next))
    .catch((e) => {
      console.error("[cos-queue] handler failed:", e && e.message);
      if (!res.headersSent) res.status(500).json({ error: "server_error" });
    });

const notSetUp = (e) => !!e && (e.code === "42P01" || e.code === "PGRST205" || /does not exist|Could not find the table|schema cache/i.test(String(e.message || "")));
function db(res) {
  const sb = getSupabase();
  if (!sb) res.status(503).json({ error: "supabase_unavailable" });
  return sb;
}
function fail(res, error) {
  if (notSetUp(error)) return res.status(503).json({ error: "queue_not_set_up" });
  throw new Error((error && error.message) || "database error");
}

const ITEM_COLS = "ask,title,detail,action,area,kind,sort,rank,status,mode,chat_yes,undoable,money,minor,due,source_url,note,held_until,item_created_at,synced_at,synced_by";
const DEC_COLS = "id,ask,decision,note,until,decided_by,decided_at,withdrawn_at,taken_at,taken_by,taken_result";

async function openTap(sb, ask) {
  const { data, error } = await sb.from("cos_decisions").select(DEC_COLS).eq("ask", ask).is("taken_at", null).is("withdrawn_at", null).maybeSingle();
  return { data, error };
}

router.get("/", safe(async (req, res) => {
  const sb = db(res);
  if (!sb) return;
  const [items, last, taps] = await Promise.all([
    sb.from("cos_queue").select(ITEM_COLS).in("status", Q.OPEN),
    sb.from("cos_queue").select("synced_at,synced_by").order("synced_at", { ascending: false }).limit(1),
    sb.from("cos_decisions").select(DEC_COLS).is("taken_at", null).is("withdrawn_at", null),
  ]);
  for (const r of [items, last, taps]) {
    if (r.error) {
      // Before migration 047 the queue is simply not there yet.
      if (notSetUp(r.error)) return res.json({ set_up: false, full_url: Q.FULL_URL });
      return fail(res, r.error);
    }
  }
  const tapBy = new Map((taps.data || []).map((d) => [d.ask, d]));
  const list = (items.data || []).map((r) => Q.viewItem(r, tapBy.get(r.ask)));
  const g = Q.group(list);
  const syncedAt = last.data && last.data[0] ? last.data[0].synced_at : null;
  const stale = !syncedAt || Date.now() - new Date(syncedAt).getTime() > Q.STALE_HOURS * 3600 * 1000;
  res.json({
    set_up: true,
    synced_at: syncedAt,
    synced_by: last.data && last.data[0] ? last.data[0].synced_by || null : null,
    stale,
    quiet: Q.quiet(),
    counts: { fires: g.fires.length, decisions: g.decisions.length + g.more.length, keys: g.keys.length, batch: g.batch.length, parked: g.parked.length, fyi: g.fyi.length, pending: tapBy.size },
    groups: g,
    full_url: Q.FULL_URL,
  });
}));

router.get("/:ask", safe(async (req, res) => {
  const ask = String(req.params.ask || "");
  if (!Q.ASK_RE.test(ask)) return res.status(404).json({ error: "not_found" });
  const sb = db(res);
  if (!sb) return;
  const { data: item, error } = await sb.from("cos_queue").select(ITEM_COLS).eq("ask", ask).maybeSingle();
  if (error) return fail(res, error);
  if (!item) return res.status(404).json({ error: "not_found" });
  const { data: taps, error: e2 } = await sb.from("cos_decisions").select(DEC_COLS).eq("ask", ask).order("decided_at", { ascending: false }).limit(5);
  if (e2) return fail(res, e2);
  const open = (taps || []).find((d) => !d.taken_at && !d.withdrawn_at) || null;
  res.json({ item: Q.viewItem(item, open), taps: (taps || []).map(Q.viewDecision), open: Q.OPEN.includes(item.status), full_url: Q.FULL_URL });
}));

router.post("/:ask/decision", safe(async (req, res) => {
  const ask = String(req.params.ask || "");
  if (!Q.ASK_RE.test(ask)) return res.status(404).json({ error: "not_found" });
  const sb = db(res);
  if (!sb) return;
  const { data: item, error } = await sb.from("cos_queue").select("ask,status,chat_yes").eq("ask", ask).maybeSingle();
  if (error) return fail(res, error);
  if (!item) return res.status(404).json({ error: "not_found" });
  const input = Q.decisionInput(req.body, item);
  if (input.error) return res.status(input.error === "item_closed" ? 409 : 400).json({ error: input.error });
  const row = { ...input.value, decided_by: req.session.userEmail, decided_at: new Date().toISOString() };
  // One open tap per item: a new one replaces the tap no run has taken yet.
  const cur = await openTap(sb, ask);
  if (cur.error) return fail(res, cur.error);
  let saved;
  if (cur.data) {
    const { data, error: e3 } = await sb.from("cos_decisions").update(row).eq("id", cur.data.id).is("taken_at", null).is("withdrawn_at", null).select(DEC_COLS);
    if (e3) return fail(res, e3);
    saved = data && data[0];
  }
  if (!saved) {
    const { data, error: e4 } = await sb.from("cos_decisions").insert({ ask, ...row }).select(DEC_COLS).single();
    // The same tap from two phones at once: the first one stands.
    if (e4 && e4.code === "23505") return res.status(409).json({ error: "tap_in_flight" });
    if (e4) return fail(res, e4);
    saved = data;
  }
  res.status(201).json({ decision: Q.viewDecision(saved), needs_chat_yes: input.value.decision === "yes" && !!item.chat_yes });
}));

router.post("/:ask/withdraw", safe(async (req, res) => {
  const ask = String(req.params.ask || "");
  if (!Q.ASK_RE.test(ask)) return res.status(404).json({ error: "not_found" });
  const sb = db(res);
  if (!sb) return;
  const cur = await openTap(sb, ask);
  if (cur.error) return fail(res, cur.error);
  if (!cur.data) return res.status(404).json({ error: "nothing_to_withdraw" });
  const { data, error } = await sb.from("cos_decisions").update({ withdrawn_at: new Date().toISOString() }).eq("id", cur.data.id).is("taken_at", null).select(DEC_COLS);
  if (error) return fail(res, error);
  // A run carried it over in the same instant: it stands.
  if (!data || !data.length) return res.status(409).json({ error: "already_taken" });
  res.json({ decision: Q.viewDecision(data[0]) });
}));

module.exports = router;
