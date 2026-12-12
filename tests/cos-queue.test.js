// Kyron's Action Queue in the TOJ app: the rules (utils/cos-queue.js), the
// routes (routes/cos-queue.js) and the fire notifications
// (utils/cos-queue-worker.js), in-process on the fake Supabase.
//
//   node --test tests/cos-queue.test.js

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

process.env.ADMIN_EMAILS = "kyron@toj.test";

const express = require("express");
const session = require("express-session");
const Q = require("../utils/cos-queue");
const T = require("../utils/team");
const push = require("../utils/push");
const worker = require("../utils/cos-queue-worker");
const { setSupabase } = require("../utils/supabase");
const { fakeSupabase } = require("./helpers/fake-supabase");
const router = require("../routes/cos-queue");

const OWNER = "kyron@toj.test", ANA = "ana@toj.test";
// Eastern time: Dec 11, 2026 is EST (UTC-5); Jul 1 is EDT (UTC-4).
const at = (iso) => new Date(iso);

test("quiet hours are 11 PM to 6 AM Eastern, in winter and in summer", () => {
  assert.equal(Q.quiet(at("2026-12-12T03:59:00Z")), false); // 10:59 PM EST
  assert.equal(Q.quiet(at("2026-12-12T04:00:00Z")), true); // 11:00 PM
  assert.equal(Q.quiet(at("2026-12-12T08:13:00Z")), true); // 3:13 AM
  assert.equal(Q.quiet(at("2026-12-12T10:59:00Z")), true); // 5:59 AM
  assert.equal(Q.quiet(at("2026-12-12T11:00:00Z")), false); // 6:00 AM
  assert.equal(Q.quiet(at("2026-07-01T03:00:00Z")), true); // 11:00 PM EDT
  assert.equal(Q.quiet(at("2026-07-01T10:00:00Z")), false); // 6:00 AM EDT
  assert.equal(Q.etDate(at("2026-12-12T04:30:00Z")), "2026-12-11");
});

test("only a Consent item may go out in quiet hours", () => {
  assert.equal(Q.overnightOk({ kind: "Consent" }), true);
  assert.equal(Q.overnightOk({ kind: "Money" }), false);
  assert.equal(Q.overnightOk(null), false);
});

test("a tap: each decision checked against its item", () => {
  const waiting = { status: "waiting" }, held = { status: "held" }, done = { status: "done" };
  const today = "2026-12-11";
  assert.deepEqual(Q.decisionInput({ decision: "yes" }, waiting, today), { value: { decision: "yes", note: null, until: null } });
  assert.equal(Q.decisionInput({ decision: "maybe" }, waiting, today).error, "invalid_decision");
  assert.equal(Q.decisionInput({}, waiting, today).error, "invalid_decision");
  assert.equal(Q.decisionInput({ decision: "yes" }, done, today).error, "item_closed");
  assert.equal(Q.decisionInput({ decision: "yes" }, null, today).error, "item_closed");
  assert.equal(Q.decisionInput({ decision: "back" }, waiting, today).error, "not_parked");
  assert.deepEqual(Q.decisionInput({ decision: "back" }, held, today).value, { decision: "back", note: null, until: null });
  assert.equal(Q.decisionInput({ decision: "change" }, waiting, today).error, "note_required");
  assert.equal(Q.decisionInput({ decision: "change", note: "   " }, waiting, today).error, "note_required");
  assert.deepEqual(Q.decisionInput({ decision: "change", note: "  Make it  $150 " }, waiting, today).value, { decision: "change", note: "Make it $150", until: null });
  assert.equal(Q.decisionInput({ decision: "no", note: "x".repeat(601) }, waiting, today).error, "note_too_long");
  assert.equal(Q.decisionInput({ decision: "no", note: 5 }, waiting, today).error, "invalid_note");
  // Park: a week out by default; a date after today and within 90 days.
  assert.equal(Q.decisionInput({ decision: "park" }, waiting, today).value.until, "2026-12-18");
  assert.equal(Q.decisionInput({ decision: "park", until: "2027-01-05" }, waiting, today).value.until, "2027-01-05");
  for (const bad of ["2026-12-11", "2026-12-01", "2027-03-12", "2026-02-30", "soon", 20261220]) assert.equal(Q.decisionInput({ decision: "park", until: bad }, waiting, today).error, "invalid_until", String(bad));
  assert.equal(Q.decisionInput({ decision: "yes", until: "2026-12-20" }, waiting, today).error, "invalid_until");
  assert.equal(Q.decisionInput([], waiting, today).error, "invalid_decision");
});

test("sections: fires, the top 5 decisions, keys, batch, parked; ready-for-chat items first", () => {
  const it = (ask, sort, extra = {}) => ({ ask, sort, status: "waiting", rank: null, due: null, chat_yes: false, ...extra });
  const g = Q.group([
    it("ASK-1", "decision", { rank: 3 }),
    it("ASK-2", "decision", { rank: 1 }),
    it("ASK-3", "decision"),
    it("ASK-4", "decision", { due: "2026-12-15" }),
    it("ASK-5", "decision", { rank: 2 }),
    it("ASK-6", "decision"),
    it("ASK-7", "decision", { status: "approved", chat_yes: true }),
    it("ASK-8", "fire"),
    it("ASK-9", "keys"),
    it("ASK-10", "batch"),
    it("ASK-11", "fyi"),
    it("ASK-12", "fire", { status: "held" }),
  ]);
  assert.deepEqual(g.fires.map((x) => x.ask), ["ASK-8"]);
  assert.deepEqual(g.decisions.map((x) => x.ask), ["ASK-7", "ASK-2", "ASK-5", "ASK-1", "ASK-4"]);
  assert.deepEqual(g.more.map((x) => x.ask), ["ASK-3", "ASK-6"]);
  assert.deepEqual([g.keys[0].ask, g.batch[0].ask, g.fyi[0].ask, g.parked[0].ask], ["ASK-9", "ASK-10", "ASK-11", "ASK-12"]);
});

test("a notification names the number and area, never the title", () => {
  const p = Q.pushPayload({ ask: "ASK-31", area: "Digital Scouts", kind: "Consent", title: "Takedown for athlete 4471" });
  assert.equal(p.body, "A consent item needs you: ASK-31 (Digital Scouts).");
  assert.equal(p.url, "/app/#queue-item/ASK-31");
  assert.ok(!JSON.stringify(p).includes("4471"));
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
async function as(email) {
  if (jar[email]) return jar[email];
  // Kyron's account is the owner account (role 'admin'): the one that decides.
  const r = await call("POST", "/__test/session", { email, role: email === OWNER ? "admin" : "user" });
  return (jar[email] = r.cookie.split(";")[0]);
}
const recent = () => new Date(Date.now() - 2 * 3600 * 1000).toISOString();
const row = (ask, extra = {}) => ({ ask, title: "Item " + ask, area: "Company", sort: "decision", rank: null, status: "waiting", chat_yes: false, minor: false, synced_at: recent(), synced_by: "night", alerted_at: null, notified_at: null, ...extra });

before(async () => {
  const app = express();
  app.use(express.json());
  app.use(session({ secret: "cos-queue-test", resave: false, saveUninitialized: false }));
  app.post("/__test/session", (req, res) => { req.session.userEmail = req.body.email; req.session.userRole = req.body.role; res.json({ ok: true }); });
  app.use("/api/cos-queue", router);
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server && server.close(); setSupabase(null); push.setSender(null); });
beforeEach(() => {
  db = fakeSupabase({
    team_members: [{ email: ANA, name: "Ana Ruiz", role: "approver", tools: ["studio", "gfs"], regions: [], status: "active" }],
    cos_queue: [
      row("ASK-22", { sort: "keys", title: "Fix Render billing", kind: "Money" }),
      row("ASK-25", { sort: "fire", title: "Tampa stop: 0 of 2 crew", rank: 1, kind: "Decision" }),
      row("ASK-1", { rank: 2, kind: "Decision" }),
      row("ASK-15", { sort: "batch", kind: "Merge", chat_yes: true }),
      row("ASK-9", { status: "held", held_until: "2026-12-18" }),
      row("ASK-13", { status: "done" }),
      row("ASK-14", { status: "declined" }),
    ],
    cos_decisions: [],
    push_subscriptions: [],
  });
  setSupabase(db);
  T.forget();
});

test("owner only: signed out, a team member and a stranger are all turned away", async () => {
  assert.equal((await call("GET", "/api/cos-queue")).status, 401);
  assert.equal((await call("GET", "/api/cos-queue", undefined, await as(ANA))).status, 403);
  assert.equal((await call("GET", "/api/cos-queue", undefined, await as("stranger@toj.test"))).status, 403);
  assert.equal((await call("POST", "/api/cos-queue/ASK-1/decision", { decision: "yes" }, await as(ANA))).status, 403);
  assert.equal(db.tables.cos_decisions.length, 0);
});

test("the list: open items only, in sections, with when the copy was made", async () => {
  const r = await call("GET", "/api/cos-queue", undefined, await as(OWNER));
  assert.equal(r.status, 200);
  assert.equal(r.data.set_up, true);
  assert.equal(r.data.stale, false);
  assert.equal(r.data.synced_by, "night");
  assert.deepEqual(r.data.groups.fires.map((x) => x.ask), ["ASK-25"]);
  assert.deepEqual(r.data.groups.decisions.map((x) => x.ask), ["ASK-1"]);
  assert.deepEqual(r.data.groups.keys.map((x) => x.ask), ["ASK-22"]);
  assert.deepEqual(r.data.groups.batch.map((x) => x.ask), ["ASK-15"]);
  assert.deepEqual(r.data.groups.parked.map((x) => x.ask), ["ASK-9"]);
  const all = Object.values(r.data.groups).flat().map((x) => x.ask);
  assert.ok(!all.includes("ASK-13") && !all.includes("ASK-14"));
  assert.equal(r.data.full_url, Q.FULL_URL);
  // A copy more than a night old says so.
  db.tables.cos_queue.forEach((x) => { x.synced_at = new Date(Date.now() - 30 * 3600 * 1000).toISOString(); });
  assert.equal((await call("GET", "/api/cos-queue", undefined, await as(OWNER))).data.stale, true);
});

test("before migration 047 the list says it isn't set up", async () => {
  const missing = { code: "PGRST205", message: "Could not find the table 'public.cos_queue' in the schema cache" };
  setSupabase({ from: () => { const q = { select: () => q, in: () => q, is: () => q, order: () => q, limit: () => q, eq: () => q, maybeSingle: () => q, then: (ok) => ok({ data: null, error: missing }) }; return q; } });
  const r = await call("GET", "/api/cos-queue", undefined, await as(OWNER));
  assert.equal(r.status, 200);
  assert.equal(r.data.set_up, false);
  assert.equal((await call("GET", "/api/cos-queue/ASK-1", undefined, await as(OWNER))).data.error, "queue_not_set_up");
});

test("a tap is recorded for the next run; a second tap replaces it; it can be taken back", async () => {
  const me = await as(OWNER);
  const yes = await call("POST", "/api/cos-queue/ASK-1/decision", { decision: "yes" }, me);
  assert.equal(yes.status, 201);
  assert.equal(yes.data.decision.decision, "yes");
  assert.equal(yes.data.needs_chat_yes, false);
  assert.equal(db.tables.cos_decisions.length, 1);
  assert.equal(db.tables.cos_decisions[0].decided_by, OWNER);
  // The item itself isn't changed: the agents do that.
  assert.equal(db.tables.cos_queue.find((x) => x.ask === "ASK-1").status, "waiting");
  // Changed his mind before a run took it: one open tap, the new one.
  const park = await call("POST", "/api/cos-queue/ASK-1/decision", { decision: "park", until: Q.addDays(Q.etDate(), 3) }, me);
  assert.equal(park.status, 201);
  assert.equal(db.tables.cos_decisions.length, 1);
  assert.equal(db.tables.cos_decisions[0].decision, "park");
  const list = await call("GET", "/api/cos-queue", undefined, me);
  assert.equal(list.data.groups.decisions[0].pending.decision, "park");
  assert.equal(list.data.counts.pending, 1);
  const back = await call("POST", "/api/cos-queue/ASK-1/withdraw", {}, me);
  assert.equal(back.status, 200);
  assert.equal(back.data.decision.withdrawn, true);
  assert.equal((await call("POST", "/api/cos-queue/ASK-1/withdraw", {}, me)).status, 404);
  // Once a run has taken a tap, the next tap is a new row.
  await call("POST", "/api/cos-queue/ASK-1/decision", { decision: "no" }, me);
  db.tables.cos_decisions.find((d) => d.decision === "no").taken_at = new Date().toISOString();
  await call("POST", "/api/cos-queue/ASK-1/decision", { decision: "change", note: "Ask for two quotes" }, me);
  assert.equal(db.tables.cos_decisions.length, 3);
});

test("a yes on an item under the hard rules says it still needs the chat yes", async () => {
  const r = await call("POST", "/api/cos-queue/ASK-15/decision", { decision: "yes" }, await as(OWNER));
  assert.equal(r.status, 201);
  assert.equal(r.data.needs_chat_yes, true);
});

test("bad taps: unknown item, closed item, bad decision, back on an item that isn't parked", async () => {
  const me = await as(OWNER);
  assert.equal((await call("POST", "/api/cos-queue/ASK-99/decision", { decision: "yes" }, me)).status, 404);
  assert.equal((await call("POST", "/api/cos-queue/not-an-ask/decision", { decision: "yes" }, me)).status, 404);
  assert.equal((await call("POST", "/api/cos-queue/ASK-13/decision", { decision: "yes" }, me)).status, 409);
  assert.equal((await call("POST", "/api/cos-queue/ASK-1/decision", { decision: "merge" }, me)).data.error, "invalid_decision");
  assert.equal((await call("POST", "/api/cos-queue/ASK-1/decision", { decision: "back" }, me)).data.error, "not_parked");
  assert.equal((await call("POST", "/api/cos-queue/ASK-9/decision", { decision: "back" }, me)).status, 201);
  assert.equal((await call("POST", "/api/cos-queue/ASK-1/decision", { decision: "change" }, me)).data.error, "note_required");
  assert.equal(db.tables.cos_decisions.length, 1);
});

test("one item: its facts and its last taps", async () => {
  const me = await as(OWNER);
  await call("POST", "/api/cos-queue/ASK-22/decision", { decision: "done", note: "Card updated on Render" }, me);
  const r = await call("GET", "/api/cos-queue/ASK-22", undefined, me);
  assert.equal(r.status, 200);
  assert.equal(r.data.item.title, "Fix Render billing");
  assert.equal(r.data.item.pending.decision, "done");
  assert.equal(r.data.taps.length, 1);
  assert.equal(r.data.open, true);
  assert.equal((await call("GET", "/api/cos-queue/ASK-13", undefined, me)).data.open, false);
  assert.equal((await call("GET", "/api/cos-queue/ASK-77", undefined, me)).status, 404);
});

// ── Fire notifications ──────────────────────────────────────────────────
test("a fire goes to the owner once; in quiet hours only a Consent fire goes", async () => {
  const sent = [];
  push.setSender(async (sub, payload) => { sent.push({ to: sub.email, payload }); return {}; });
  db.tables.push_subscriptions.push({ id: "p1", email: OWNER, endpoint: "https://push.test/1", p256dh: "k", auth: "a", fail_count: 0, kind: "web" });
  db.tables.cos_queue.push(row("ASK-31", { sort: "fire", kind: "Consent", minor: true, title: "Takedown request" }));
  db.tables.cos_queue.push(row("ASK-32", { sort: "fire", kind: "Decision", alerted_at: recent() })); // the brief already named it
  // 3:13 AM Eastern: only the Consent fire.
  assert.equal(await worker.pass(at("2026-12-12T08:13:00Z")), 1);
  assert.deepEqual(sent.map((s) => s.payload.tag), ["cos-ASK-31"]);
  assert.ok(!JSON.stringify(sent).includes("Takedown"));
  // 6:07 AM: the held fire goes now; nothing goes twice; the alerted one never.
  assert.equal(await worker.pass(at("2026-12-12T11:07:00Z")), 1);
  assert.deepEqual(sent.map((s) => s.payload.tag), ["cos-ASK-31", "cos-ASK-25"]);
  assert.equal(await worker.pass(at("2026-12-12T11:12:00Z")), 0);
  assert.ok(db.tables.cos_queue.find((x) => x.ask === "ASK-25").notified_at);
  assert.equal(db.tables.cos_queue.find((x) => x.ask === "ASK-32").notified_at, null);
});
