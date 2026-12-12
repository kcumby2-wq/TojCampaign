// Kyron's Action Queue in the TOJ app (migration 047; the rules are in
// utils/cos-queue.js, the screens in public/app/queue.js, the agents' side in
// docs/cos-queue.md). Owner only: the queue holds money, legal and consent
// items, so a team role never opens it.
//
//   GET  /api/cos-queue                 the open items, in the screen's
//                                       sections, with when the copy was made
//   GET  /api/cos-queue/items           every item, open or closed (the admin
//                                       page's search and filters)
//   GET  /api/cos-queue/health          each Chief of Staff run's report, the
//                                       runs due and missed, the next run
//   GET  /api/cos-queue/:ask            one item, its last taps, its history
//   POST /api/cos-queue/batch           { asks, decision, until? }: the Friday
//                                       batch in one tap (yes, no or park)
//   POST /api/cos-queue/:ask/decision   { decision, note?, until? }
//                                       yes | no | park | back | done | change
//                                       or { pick: true }: go with Claude's pick
//   POST /api/cos-queue/:ask/withdraw   take back a tap no run has carried yet
//
// Everyone on ADMIN_EMAILS sees the queue; only Kyron answers it
// (Q.canDecide: COS_DECIDERS, or the owner account).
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

const ITEM_COLS_047 = "ask,title,detail,action,area,kind,sort,rank,status,mode,chat_yes,undoable,money,minor,due,source_url,note,held_until,item_created_at,synced_at,synced_by";
// Migration 049's columns: Claude's pick, owner and date, status time.
const ITEM_COLS = ITEM_COLS_047 + ",pick,pick_answer,owner,eta,status_at";
const DEC_COLS = "id,ask,decision,note,until,decided_by,decided_at,withdrawn_at,taken_at,taken_by,taken_result";
const RUN_COLS = "id,run,started_at,finished_at,ok,carried,copied,skipped,note,missed,alerted_at";
const EVENT_COLS = "ask,at,by_run,what,from_value,to_value";

// A column the database doesn't have yet (before 049).
const missingColumn = (e) => !!e && (e.code === "42703" || e.code === "PGRST204" || /column .* does not exist|Could not find the '.*' column/i.test(String(e.message || "")));
// Items, with 049's columns when the database has them.
async function items(build) {
  const r = await build(ITEM_COLS);
  if (r.error && missingColumn(r.error)) return build(ITEM_COLS_047);
  return r;
}

async function openTap(sb, ask) {
  const { data, error } = await sb.from("cos_decisions").select(DEC_COLS).eq("ask", ask).is("taken_at", null).is("withdrawn_at", null).maybeSingle();
  return { data, error };
}

const decider = (req) => Q.canDecide(req.session && req.session.userEmail, req.session && req.session.userRole);

// Record one answer: a new one replaces the open tap no run has taken yet.
// Returns { decision } or { status, error }.
async function record(sb, ask, value, email) {
  const row = { ...value, decided_by: email, decided_at: new Date().toISOString() };
  const cur = await openTap(sb, ask);
  if (cur.error) return { fail: cur.error };
  let saved;
  if (cur.data) {
    const { data, error } = await sb.from("cos_decisions").update(row).eq("id", cur.data.id).is("taken_at", null).is("withdrawn_at", null).select(DEC_COLS);
    if (error) return { fail: error };
    saved = data && data[0];
  }
  if (!saved) {
    const { data, error } = await sb.from("cos_decisions").insert({ ask, ...row }).select(DEC_COLS).single();
    // The same tap from two phones at once: the first one stands.
    if (error && error.code === "23505") return { status: 409, error: "tap_in_flight" };
    if (error) return { fail: error };
    saved = data;
  }
  return { decision: saved };
}

function nextRunView(now = new Date()) {
  const n = Q.nextRun(now);
  return n ? { run: n.run, label: n.label, at: n.at.toISOString() } : null;
}

router.get("/", safe(async (req, res) => {
  const sb = db(res);
  if (!sb) return;
  const [open, last, taps] = await Promise.all([
    items((cols) => sb.from("cos_queue").select(cols).in("status", Q.OPEN)),
    sb.from("cos_queue").select("synced_at,synced_by").order("synced_at", { ascending: false }).limit(1),
    sb.from("cos_decisions").select(DEC_COLS).is("taken_at", null).is("withdrawn_at", null),
  ]);
  for (const r of [open, last, taps]) {
    if (r.error) {
      // Before migration 047 the queue is simply not there yet.
      if (notSetUp(r.error)) return res.json({ set_up: false, full_url: Q.FULL_URL });
      return fail(res, r.error);
    }
  }
  const tapBy = new Map((taps.data || []).map((d) => [d.ask, d]));
  const today = Q.etDate();
  const list = (open.data || []).map((r) => Q.viewItem(r, tapBy.get(r.ask), today));
  const g = Q.group(list);
  const flagged = (f) => list.filter((x) => x.flags.includes(f)).length;
  const syncedAt = last.data && last.data[0] ? last.data[0].synced_at : null;
  const stale = !syncedAt || Date.now() - new Date(syncedAt).getTime() > Q.STALE_HOURS * 3600 * 1000;
  res.json({
    set_up: true,
    synced_at: syncedAt,
    synced_by: last.data && last.data[0] ? last.data[0].synced_by || null : null,
    stale,
    quiet: Q.quiet(),
    counts: {
      fires: g.fires.length, decisions: g.decisions.length + g.more.length, keys: g.keys.length, batch: g.batch.length, parked: g.parked.length, fyi: g.fyi.length, pending: tapBy.size,
      overdue: flagged("overdue"), stuck: list.filter((x) => x.flags.includes("approved_long") || x.flags.includes("late")).length, no_owner: flagged("no_owner"), no_date: flagged("no_date"),
    },
    groups: g,
    can_decide: decider(req),
    next_run: nextRunView(),
    full_url: Q.FULL_URL,
  });
}));

// Every item, open or closed, for the admin page's search and filters.
router.get("/items", safe(async (req, res) => {
  const sb = db(res);
  if (!sb) return;
  const [all, taps] = await Promise.all([
    items((cols) => sb.from("cos_queue").select(cols).order("item_created_at", { ascending: false }).limit(500)),
    sb.from("cos_decisions").select(DEC_COLS).is("taken_at", null).is("withdrawn_at", null),
  ]);
  for (const r of [all, taps]) {
    if (r.error) {
      if (notSetUp(r.error)) return res.json({ set_up: false, items: [], full_url: Q.FULL_URL });
      return fail(res, r.error);
    }
  }
  const tapBy = new Map((taps.data || []).map((d) => [d.ask, d]));
  const today = Q.etDate();
  res.json({ set_up: true, items: (all.data || []).map((r) => Q.viewItem(r, tapBy.get(r.ask), today)), areas: Q.AREAS, can_decide: decider(req), full_url: Q.FULL_URL });
}));

// The health strip: each run due in the last day and how it went, the last
// reports, the next run, and answers still waiting.
router.get("/health", safe(async (req, res) => {
  const sb = db(res);
  if (!sb) return;
  const now = new Date();
  const since = new Date(now.getTime() - 26 * 3600 * 1000);
  const [runs, last, taps] = await Promise.all([
    sb.from("cos_runs").select(RUN_COLS).gte("started_at", new Date(since.getTime() - 12 * 3600 * 1000).toISOString()).order("started_at", { ascending: false }).limit(60),
    sb.from("cos_queue").select("synced_at,synced_by").order("synced_at", { ascending: false }).limit(1),
    sb.from("cos_decisions").select("decided_at").is("taken_at", null).is("withdrawn_at", null).order("decided_at", { ascending: true }),
  ]);
  if (last.error) {
    if (notSetUp(last.error)) return res.json({ set_up: false });
    return fail(res, last.error);
  }
  if (taps.error) return fail(res, taps.error);
  // Before 049 the runs don't report yet: the strip goes by the copy.
  const reports = runs.error ? [] : runs.data || [];
  if (runs.error && !notSetUp(runs.error)) console.warn("[cos-queue] runs read failed:", runs.error.message);
  const lastCopy = last.data && last.data[0] ? last.data[0].synced_at : null;
  const due = Q.runStates(Q.runsBetween(since, now), reports, lastCopy, now);
  const waiting = taps.data || [];
  res.json({
    set_up: true,
    reporting: !runs.error,
    now: now.toISOString(),
    last_copy: lastCopy ? { at: lastCopy, by: last.data[0].synced_by || null } : null,
    due,
    problems: due.filter((d) => d.state === "failed" || d.state === "missed" || d.state === "late").length,
    next_run: nextRunView(now),
    pending: { count: waiting.length, oldest: waiting.length ? waiting[0].decided_at : null },
    recent: reports.slice(0, 12).map(Q.viewRun),
  });
}));

// The Friday batch in one tap: yes, no or park for several items at once.
// Each is checked and recorded as its own answer.
router.post("/batch", safe(async (req, res) => {
  if (!decider(req)) return res.status(403).json({ error: "decider_only" });
  const input = Q.batchInput(req.body);
  if (input.error) return res.status(input.error === "not_found" ? 404 : 400).json({ error: input.error });
  const sb = db(res);
  if (!sb) return;
  const { data: rows, error } = await sb.from("cos_queue").select("ask,status,chat_yes,sort").in("ask", input.value.asks);
  if (error) return fail(res, error);
  const byAsk = new Map((rows || []).map((r) => [r.ask, r]));
  const results = [];
  for (const ask of input.value.asks) {
    const item = byAsk.get(ask);
    if (!item) { results.push({ ask, error: "not_found" }); continue; }
    const one = Q.decisionInput(input.value.body, item);
    if (one.error) { results.push({ ask, error: one.error }); continue; }
    const r = await record(sb, ask, one.value, req.session.userEmail);
    if (r.fail) return fail(res, r.fail);
    if (r.error) { results.push({ ask, error: r.error }); continue; }
    results.push({ ask, decision: Q.viewDecision(r.decision), needs_chat_yes: one.value.decision === "yes" && !!item.chat_yes });
  }
  const saved = results.filter((r) => r.decision).length;
  res.status(saved ? 201 : 400).json({ saved, results, next_run: nextRunView() });
}));

router.get("/:ask", safe(async (req, res) => {
  const ask = String(req.params.ask || "");
  if (!Q.ASK_RE.test(ask)) return res.status(404).json({ error: "not_found" });
  const sb = db(res);
  if (!sb) return;
  const { data: item, error } = await items((cols) => sb.from("cos_queue").select(cols).eq("ask", ask).maybeSingle());
  if (error) return fail(res, error);
  if (!item) return res.status(404).json({ error: "not_found" });
  const [t, ev] = await Promise.all([
    sb.from("cos_decisions").select(DEC_COLS).eq("ask", ask).order("decided_at", { ascending: false }).limit(20),
    sb.from("cos_queue_events").select(EVENT_COLS).eq("ask", ask).order("at", { ascending: true }).limit(100),
  ]);
  if (t.error) return fail(res, t.error);
  // Before 049 there's no history table: the item still opens.
  if (ev.error && !notSetUp(ev.error)) console.warn("[cos-queue] history read failed:", ev.error.message);
  const taps = t.data || [];
  const open = taps.find((d) => !d.taken_at && !d.withdrawn_at) || null;
  res.json({
    item: Q.viewItem(item, open),
    taps: taps.map(Q.viewDecision),
    history: ev.error ? [] : (ev.data || []).map((e) => ({ at: e.at, by: e.by_run || null, what: e.what, from: e.from_value || null, to: e.to_value || null })),
    open: Q.OPEN.includes(item.status),
    can_decide: decider(req),
    next_run: nextRunView(),
    full_url: Q.FULL_URL,
  });
}));

router.post("/:ask/decision", safe(async (req, res) => {
  const ask = String(req.params.ask || "");
  if (!Q.ASK_RE.test(ask)) return res.status(404).json({ error: "not_found" });
  if (!decider(req)) return res.status(403).json({ error: "decider_only" });
  const sb = db(res);
  if (!sb) return;
  const usePick = !!(req.body && req.body.pick === true);
  const { data: item, error } = await items((cols) => sb.from("cos_queue").select(cols).eq("ask", ask).maybeSingle());
  if (error) return fail(res, error);
  if (!item) return res.status(404).json({ error: "not_found" });
  let body = req.body;
  if (usePick) {
    const p = Q.pickBody(item);
    if (p.error) return res.status(400).json({ error: p.error });
    body = p.body;
  }
  const input = Q.decisionInput(body, item);
  if (input.error) return res.status(input.error === "item_closed" ? 409 : 400).json({ error: input.error });
  const r = await record(sb, ask, input.value, req.session.userEmail);
  if (r.fail) return fail(res, r.fail);
  if (r.error) return res.status(r.status).json({ error: r.error });
  res.status(201).json({ decision: Q.viewDecision(r.decision), needs_chat_yes: input.value.decision === "yes" && !!item.chat_yes, chat_url: input.value.decision === "yes" && item.chat_yes ? Q.chatUrl(ask) : null, next_run: nextRunView() });
}));

router.post("/:ask/withdraw", safe(async (req, res) => {
  const ask = String(req.params.ask || "");
  if (!Q.ASK_RE.test(ask)) return res.status(404).json({ error: "not_found" });
  if (!decider(req)) return res.status(403).json({ error: "decider_only" });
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
