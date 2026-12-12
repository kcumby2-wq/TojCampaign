// Kyron's Action Queue in the TOJ app, second round (migration 049): the run
// schedule, flags, Claude's pick, the Friday batch, who may answer, the
// health strip, each item's history and the run alerts. In-process on the
// fake Supabase. Made-up items only.
//
//   node --test tests/cos-queue-round2.test.js

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

process.env.ADMIN_EMAILS = "kyron@toj.test,ops@toj.test";
delete process.env.COS_DECIDERS;

const express = require("express");
const session = require("express-session");
const Q = require("../utils/cos-queue");
const push = require("../utils/push");
const worker = require("../utils/cos-queue-worker");
const { setSupabase } = require("../utils/supabase");
const { fakeSupabase } = require("./helpers/fake-supabase");
const router = require("../routes/cos-queue");

const OWNER = "kyron@toj.test", OPS = "ops@toj.test";
const at = (iso) => new Date(iso);
const iso = (d) => d.toISOString();

// ── The schedule ───────────────────────────────────────────────────────
test("the runs, in Eastern time: the night shift every day, the rest on weekdays", () => {
  // Friday Dec 11, 2026 (EST), midnight to midnight.
  const fri = Q.runsBetween(at("2026-12-11T05:00:00Z"), at("2026-12-12T05:00:00Z"));
  assert.deepEqual(fri.map((r) => r.run + " " + iso(r.at).slice(11, 16)), [
    "night 08:13", "morning 12:35", "answers 17:23", "friday 19:35", "answers 20:23", "evening 22:37",
  ]);
  // Saturday: the night shift only.
  const sat = Q.runsBetween(at("2026-12-12T05:00:00Z"), at("2026-12-13T05:00:00Z"));
  assert.deepEqual(sat.map((r) => r.run), ["night"]);
  // Summer time: the same clock times, an hour earlier in UTC.
  assert.equal(iso(Q.etInstant("2026-07-01", "17:37")), "2026-07-01T21:37:00.000Z");
  // The night the clocks go forward and the night they go back.
  assert.equal(iso(Q.etInstant("2027-03-14", "03:13")), "2027-03-14T07:13:00.000Z");
  assert.equal(iso(Q.etInstant("2026-11-01", "03:13")), "2026-11-01T08:13:00.000Z");
});

test("the next run, and the last one due two hours ago", () => {
  // Monday 12:30 PM: the noon run has gone; the next is 3:23 PM.
  const mon = at("2026-12-14T17:30:00Z");
  assert.equal(Q.nextRun(mon).run, "answers");
  assert.equal(iso(Q.nextRun(mon).at), "2026-12-14T20:23:00.000Z");
  assert.equal(Q.lastDueRun(mon).run, "morning");
  // Saturday evening: the next is Sunday's night shift.
  assert.equal(iso(Q.nextRun(at("2026-12-12T23:00:00Z")).at), "2026-12-13T08:13:00.000Z");
});

// ── Flags, links and Claude's pick ─────────────────────────────────────
test("flags: overdue, late, approved too long, nobody on it, no date", () => {
  const today = "2026-12-11";
  const f = (r) => Q.flags({ status: "waiting", ...r }, today);
  assert.deepEqual(f({ due: "2026-12-10", status_at: "2026-12-09T15:00:00Z" }), ["overdue"]);
  assert.deepEqual(f({ due: "2026-12-20", status_at: "2026-12-01T15:00:00Z" }), ["waiting_long"]);
  assert.deepEqual(f({ status: "approved", owner: "night shift", eta: "2026-12-10", status_at: "2026-12-09T15:00:00Z" }), ["late"]);
  assert.deepEqual(f({ status: "approved", status_at: "2026-11-23T15:00:00Z" }), ["approved_long", "no_owner", "no_date"]);
  assert.deepEqual(f({ status: "approved", owner: "Kyron", eta: "2026-12-12", status_at: "2026-12-10T15:00:00Z" }), []);
  assert.deepEqual(f({ status: "held", held_until: "2026-12-18", status_at: "2026-11-01T15:00:00Z" }), []);
  assert.deepEqual(f({ status: "done", status_at: "2026-11-01T15:00:00Z" }), []);
});

test("an item under the hard rules carries a link to say yes in Claude", () => {
  assert.equal(Q.chatUrl("ASK-12"), "https://claude.ai/new?q=yes%20ASK-12");
  const v = Q.viewItem({ ask: "ASK-12", title: "Merge PR", area: "Company", sort: "batch", status: "approved", chat_yes: true }, null, "2026-12-11");
  assert.equal(v.chat_url, "https://claude.ai/new?q=yes%20ASK-12");
  assert.equal(Q.viewItem({ ask: "ASK-13", title: "x", area: "Company", status: "waiting", chat_yes: false }, null, "2026-12-11").chat_url, null);
});

test("Go with this: Claude's pick becomes the answer", () => {
  assert.deepEqual(Q.pickBody({ pick: "Yes: the $300 plan covers it", pick_answer: "yes" }).body, { decision: "yes", note: "Went with Claude's pick: Yes: the $300 plan covers it" });
  assert.deepEqual(Q.pickBody({ pick: "Ask for two quotes first", pick_answer: "change" }).body, { decision: "change", note: "Ask for two quotes first" });
  assert.equal(Q.pickBody({ pick: null, pick_answer: "yes" }).error, "no_pick");
  assert.equal(Q.pickBody({ pick: "Park it", pick_answer: "park" }).error, "no_pick");
});

test("who may answer: COS_DECIDERS when set, otherwise the owner account", () => {
  assert.equal(Q.canDecide(OWNER, "admin"), true);
  assert.equal(Q.canDecide(OPS, "staff"), false);
  assert.equal(Q.canDecide("", "admin"), false);
  process.env.COS_DECIDERS = " Kyron@TOJ.test ";
  try {
    assert.equal(Q.canDecide(OWNER, "staff"), true);
    assert.equal(Q.canDecide("someone@toj.test", "admin"), false);
  } finally {
    delete process.env.COS_DECIDERS;
  }
});

test("a run's state: reported, failed, missed, copied, running, late", () => {
  const now = at("2026-12-14T20:00:00Z"); // Monday 3:00 PM
  const due = Q.runsBetween(at("2026-12-14T05:00:00Z"), now); // night, morning, noon
  const reports = [
    { run: "night", started_at: "2026-12-14T08:14:00Z", ok: true, carried: 1, copied: 29 },
    { run: "morning", started_at: "2026-12-14T12:36:00Z", ok: false, note: "1 item skipped: ASK-40", skipped: 1 },
  ];
  const s = Q.runStates(due, reports, "2026-12-14T12:50:00Z", now);
  assert.deepEqual(s.map((x) => x.run + " " + x.state), ["night ok", "morning failed", "answers late"]);
  assert.equal(s[1].report.skipped, 1);
  // Inside its two hours, a run is still running; a copy since its time counts.
  assert.equal(Q.runStates(due, reports, "2026-12-14T12:50:00Z", at("2026-12-14T18:00:00Z"))[2].state, "running");
  assert.equal(Q.runStates(due, reports, "2026-12-14T17:30:00Z", now)[2].state, "copied");
  assert.equal(Q.runStates(due, [...reports, { run: "answers", started_at: "2026-12-14T17:23:00Z", missed: true, ok: false }], null, now)[2].state, "missed");
});

test("a run notification names the run, never what went wrong", () => {
  const p = Q.runPushPayload("failed", "evening", "r1");
  assert.equal(p.body, "The evening run reported a problem. Details are on the admin page.");
  assert.equal(Q.runPushPayload("missed", "night", "r2").body, "The night shift didn't run. Your answers may wait, and the copy may be old.");
});

// ── The routes ─────────────────────────────────────────────────────────
let server, base, db;
async function call(method, path, body, cookie) {
  const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await r.json(); } catch { data = null; }
  return { status: r.status, data, cookie: r.headers.get("set-cookie") };
}
const jar = {};
async function as(email, role) {
  const key = email + "/" + role;
  if (jar[key]) return jar[key];
  const r = await call("POST", "/__test/session", { email, role });
  return (jar[key] = r.cookie.split(";")[0]);
}
const kyron = () => as(OWNER, "admin");
const ops = () => as(OPS, "staff");
const hoursAgo = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();
const daysAgo = (d) => hoursAgo(24 * d);
const row = (ask, extra = {}) => ({ ask, title: "Item " + ask, area: "Company", sort: "decision", rank: null, status: "waiting", chat_yes: false, minor: false, item_created_at: daysAgo(2), status_at: daysAgo(2), synced_at: hoursAgo(2), synced_by: "night", alerted_at: null, notified_at: null, pick: null, pick_answer: null, owner: null, eta: null, due: null, ...extra });

before(async () => {
  const app = express();
  app.use(express.json());
  app.use(session({ secret: "cos-queue-round2", resave: false, saveUninitialized: false }));
  app.post("/__test/session", (req, res) => { req.session.userEmail = req.body.email; req.session.userRole = req.body.role; res.json({ ok: true }); });
  app.use("/api/cos-queue", router);
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server && server.close(); setSupabase(null); push.setSender(null); });
beforeEach(() => {
  db = fakeSupabase({
    cos_queue: [
      row("ASK-1", { pick: "Yes: the quote is within budget", pick_answer: "yes", rank: 1 }),
      row("ASK-2", { status: "approved", status_at: daysAgo(10), item_created_at: daysAgo(18) }),
      row("ASK-3", { status: "approved", owner: "night shift", eta: Q.addDays(Q.etDate(), 1), chat_yes: true }),
      row("ASK-15", { sort: "batch", kind: "Merge" }),
      row("ASK-16", { sort: "batch", kind: "Listing" }),
      row("ASK-17", { sort: "batch", status: "done" }),
      row("ASK-13", { status: "done", item_created_at: daysAgo(20) }),
    ],
    cos_decisions: [],
    cos_runs: [],
    cos_queue_events: [
      { ask: "ASK-2", at: daysAgo(18), by_run: "morning", what: "added", from_value: null, to_value: "waiting" },
      { ask: "ASK-2", at: daysAgo(10), by_run: "evening", what: "status", from_value: "waiting", to_value: "approved" },
    ],
    push_subscriptions: [],
    users: [{ email: OWNER, role: "admin" }, { email: OPS, role: "staff" }],
  });
  setSupabase(db);
});

test("everyone on the staff list sees the queue; only Kyron answers it", async () => {
  const seen = await call("GET", "/api/cos-queue", undefined, await ops());
  assert.equal(seen.status, 200);
  assert.equal(seen.data.can_decide, false);
  for (const [path, body] of [["/api/cos-queue/ASK-1/decision", { decision: "yes" }], ["/api/cos-queue/ASK-1/withdraw", {}], ["/api/cos-queue/batch", { asks: ["ASK-15"], decision: "yes" }]]) {
    const r = await call("POST", path, body, await ops());
    assert.equal(r.status, 403, path);
    assert.equal(r.data.error, "decider_only");
  }
  assert.equal(db.tables.cos_decisions.length, 0);
  assert.equal((await call("GET", "/api/cos-queue", undefined, await kyron())).data.can_decide, true);
  // COS_DECIDERS names who decides.
  process.env.COS_DECIDERS = OPS;
  try {
    assert.equal((await call("POST", "/api/cos-queue/ASK-1/decision", { decision: "no" }, await ops())).status, 201);
    assert.equal((await call("POST", "/api/cos-queue/ASK-1/decision", { decision: "yes" }, await kyron())).status, 403);
  } finally {
    delete process.env.COS_DECIDERS;
  }
});

test("the list: flags, counts, Claude's pick, the next run", async () => {
  const r = await call("GET", "/api/cos-queue", undefined, await kyron());
  assert.equal(r.status, 200);
  const all = Object.values(r.data.groups).flat();
  const one = all.find((x) => x.ask === "ASK-1");
  assert.equal(one.pick, "Yes: the quote is within budget");
  assert.equal(one.pick_answer, "yes");
  const two = all.find((x) => x.ask === "ASK-2");
  assert.ok(two.flags.includes("approved_long") && two.flags.includes("no_owner"));
  assert.equal(two.days, 10);
  const three = all.find((x) => x.ask === "ASK-3");
  assert.equal(three.owner, "night shift");
  assert.equal(three.chat_url, "https://claude.ai/new?q=yes%20ASK-3");
  assert.deepEqual(three.flags, []);
  assert.equal(r.data.counts.stuck, 1);
  assert.equal(r.data.counts.no_owner, 1);
  assert.ok(r.data.next_run && r.data.next_run.at > new Date().toISOString());
});

test("Go with this records Claude's pick as Kyron's answer", async () => {
  const r = await call("POST", "/api/cos-queue/ASK-1/decision", { pick: true }, await kyron());
  assert.equal(r.status, 201);
  assert.equal(r.data.decision.decision, "yes");
  assert.equal(r.data.decision.note, "Went with Claude's pick: Yes: the quote is within budget");
  assert.ok(r.data.next_run);
  // No pick on the item: nothing recorded.
  const none = await call("POST", "/api/cos-queue/ASK-2/decision", { pick: true }, await kyron());
  assert.equal(none.status, 400);
  assert.equal(none.data.error, "no_pick");
  assert.equal(db.tables.cos_decisions.length, 1);
});

test("a yes under the hard rules comes back with the chat link", async () => {
  const r = await call("POST", "/api/cos-queue/ASK-3/decision", { decision: "yes" }, await kyron());
  assert.equal(r.data.needs_chat_yes, true);
  assert.equal(r.data.chat_url, "https://claude.ai/new?q=yes%20ASK-3");
});

test("the Friday batch in one tap: each open item answered, a closed one refused", async () => {
  const me = await kyron();
  const r = await call("POST", "/api/cos-queue/batch", { asks: ["ASK-15", "ASK-16", "ASK-17", "ASK-15"], decision: "yes" }, me);
  assert.equal(r.status, 201);
  assert.equal(r.data.saved, 2);
  assert.deepEqual(r.data.results.map((x) => x.ask + ":" + (x.error || x.decision.decision)), ["ASK-15:yes", "ASK-16:yes", "ASK-17:item_closed"]);
  assert.equal(db.tables.cos_decisions.length, 2);
  // Park them all instead: the open answers are replaced, not doubled.
  const park = await call("POST", "/api/cos-queue/batch", { asks: ["ASK-15", "ASK-16"], decision: "park", until: Q.addDays(Q.etDate(), 7) }, me);
  assert.equal(park.data.saved, 2);
  assert.equal(db.tables.cos_decisions.length, 2);
  assert.ok(db.tables.cos_decisions.every((d) => d.decision === "park"));
  // Refused as a whole: no items, too many, a decision a batch can't take.
  assert.equal((await call("POST", "/api/cos-queue/batch", { asks: [], decision: "yes" }, me)).data.error, "no_items");
  assert.equal((await call("POST", "/api/cos-queue/batch", { asks: Array.from({ length: 51 }, (_, i) => "ASK-" + (100 + i)), decision: "yes" }, me)).data.error, "too_many");
  assert.equal((await call("POST", "/api/cos-queue/batch", { asks: ["ASK-15"], decision: "change" }, me)).data.error, "invalid_decision");
  assert.equal((await call("POST", "/api/cos-queue/batch", { asks: ["nope"], decision: "yes" }, me)).status, 404);
});

test("every item for the admin search, closed ones too", async () => {
  const r = await call("GET", "/api/cos-queue/items", undefined, await kyron());
  assert.equal(r.status, 200);
  assert.equal(r.data.items.length, 7);
  assert.ok(r.data.items.some((x) => x.ask === "ASK-13" && x.status === "done"));
  assert.ok(r.data.areas.includes("Sky's the Limit"));
});

test("one item's history: added, approved, and Kyron's answers", async () => {
  const me = await kyron();
  await call("POST", "/api/cos-queue/ASK-2/decision", { decision: "done", note: "Did it myself" }, me);
  const r = await call("GET", "/api/cos-queue/ASK-2", undefined, me);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.history.map((h) => h.what + ":" + (h.to || "")), ["added:waiting", "status:approved"]);
  assert.equal(r.data.history[1].by, "evening");
  assert.equal(r.data.taps[0].decision, "done");
  assert.equal(r.data.can_decide, true);
});

test("the health strip: each run due in the last day, problems counted, answers waiting", async () => {
  const now = Date.now();
  const due = Q.runsBetween(new Date(now - 26 * 3600 * 1000), new Date(now));
  // Every run due reported fine, except the newest, which failed.
  for (const d of due) db.tables.cos_runs.push({ id: "r-" + d.at.getTime(), run: d.run, started_at: new Date(d.at.getTime() + 60000).toISOString(), finished_at: new Date(d.at.getTime() + 600000).toISOString(), ok: true, carried: 0, copied: 7, skipped: 0, note: null, missed: false, alerted_at: null });
  const newest = db.tables.cos_runs[db.tables.cos_runs.length - 1];
  newest.ok = false;
  newest.skipped = 1;
  newest.note = "1 item skipped: ASK-40";
  db.tables.cos_decisions.push({ id: "d1", ask: "ASK-1", decision: "yes", note: null, until: null, decided_by: OWNER, decided_at: hoursAgo(1), withdrawn_at: null, taken_at: null, taken_by: null, taken_result: null });
  const r = await call("GET", "/api/cos-queue/health", undefined, await ops());
  assert.equal(r.status, 200);
  assert.equal(r.data.reporting, true);
  assert.equal(r.data.due.length, due.length);
  assert.equal(r.data.due[r.data.due.length - 1].state, "failed");
  assert.equal(r.data.problems, 1);
  assert.equal(r.data.pending.count, 1);
  assert.ok(r.data.next_run);
  assert.equal(r.data.recent[0].note, "1 item skipped: ASK-40");
});

test("before migration 049 the health strip goes by the copy", async () => {
  const missing = { code: "PGRST205", message: "Could not find the table 'public.cos_runs' in the schema cache" };
  const real = db;
  setSupabase({ from: (t) => (t === "cos_runs" ? { select: () => { const q = { gte: () => q, order: () => q, limit: () => q, then: (ok) => ok({ data: null, error: missing }) }; return q; } } : real.from(t)) });
  const r = await call("GET", "/api/cos-queue/health", undefined, await kyron());
  assert.equal(r.status, 200);
  assert.equal(r.data.reporting, false);
  assert.ok(r.data.last_copy);
});

// ── Run alerts ─────────────────────────────────────────────────────────
test("a run that failed goes to Kyron's phone once, and not in quiet hours", async () => {
  const sent = [];
  push.setSender(async (sub, payload) => { sent.push({ to: sub.email, payload }); return {}; });
  db.tables.push_subscriptions.push({ id: "p1", email: OWNER, endpoint: "https://push.test/1", p256dh: "k", auth: "a", fail_count: 0, kind: "web" });
  db.tables.push_subscriptions.push({ id: "p2", email: OPS, endpoint: "https://push.test/2", p256dh: "k", auth: "a", fail_count: 0, kind: "web" });
  const mon = at("2026-12-14T23:30:00Z"); // Monday 6:30 PM
  db.tables.cos_queue.forEach((x) => { x.synced_at = "2026-12-14T22:45:00Z"; });
  db.tables.cos_runs.push({ id: "r1", run: "evening", started_at: "2026-12-14T22:38:00Z", finished_at: "2026-12-14T22:50:00Z", ok: false, carried: 0, copied: 6, skipped: 1, note: "1 item skipped: ASK-40", missed: false, alerted_at: null });
  // Quiet hours hold it.
  assert.equal(await worker.runsPass(at("2026-12-15T04:30:00Z")), 0);
  assert.equal(await worker.runsPass(mon), 1);
  assert.equal(sent.length, 1, "Kyron only: the owner account decides");
  assert.equal(sent[0].to, OWNER);
  assert.equal(sent[0].payload.body, "The evening run reported a problem. Details are on the admin page.");
  assert.ok(!JSON.stringify(sent).includes("ASK-40"));
  assert.equal(await worker.runsPass(mon), 0, "once");
});

test("a run that neither reported nor copied by two hours after its time is noted and told once", async () => {
  const sent = [];
  push.setSender(async (sub, payload) => { sent.push({ to: sub.email, payload }); return {}; });
  db.tables.push_subscriptions.push({ id: "p1", email: OWNER, endpoint: "https://push.test/1", p256dh: "k", auth: "a", fail_count: 0, kind: "web" });
  // Monday 2:30 PM: the 12:23 answer run hasn't reported, and the last copy
  // was the morning brief's.
  const now = at("2026-12-14T19:30:00Z");
  db.tables.cos_queue.forEach((x) => { x.synced_at = "2026-12-14T12:50:00Z"; });
  db.tables.cos_runs.push({ id: "m1", run: "morning", started_at: "2026-12-14T12:36:00Z", finished_at: "2026-12-14T12:50:00Z", ok: true, carried: 0, copied: 7, skipped: 0, note: null, missed: false, alerted_at: null });
  assert.equal(await worker.runsPass(now), 1);
  assert.equal(sent[0].payload.body, "The answer run didn't run. Your answers may wait, and the copy may be old.");
  const noted = db.tables.cos_runs.filter((r) => r.missed);
  assert.equal(noted.length, 1);
  assert.equal(noted[0].run, "answers");
  assert.equal(noted[0].started_at, "2026-12-14T17:23:00.000Z");
  assert.equal(await worker.runsPass(at("2026-12-14T19:35:00Z")), 0, "once");
});

test("a run that copied the queue counts as run, even before the runs report", async () => {
  const sent = [];
  push.setSender(async (sub, payload) => { sent.push({ to: sub.email, payload }); return {}; });
  db.tables.push_subscriptions.push({ id: "p1", email: OWNER, endpoint: "https://push.test/1", p256dh: "k", auth: "a", fail_count: 0, kind: "web" });
  db.tables.cos_queue.forEach((x) => { x.synced_at = "2026-12-14T17:30:00Z"; });
  assert.equal(await worker.runsPass(at("2026-12-14T19:30:00Z")), 0);
  assert.equal(db.tables.cos_runs.length, 0);
  assert.equal(sent.length, 0);
});

test("two runs of the same kind in a day each get their own report", () => {
  const now = at("2026-12-14T23:00:00Z"); // Monday 6 PM
  const due = Q.runsBetween(at("2026-12-14T16:00:00Z"), now).filter((d) => d.run === "answers");
  const reports = [
    { run: "answers", started_at: "2026-12-14T20:24:00Z", ok: false, note: "1 item skipped" },
    { run: "answers", started_at: "2026-12-14T17:24:00Z", ok: true },
  ];
  assert.deepEqual(Q.runStates(due, reports, null, now).map((x) => x.state), ["ok", "failed"]);
});
