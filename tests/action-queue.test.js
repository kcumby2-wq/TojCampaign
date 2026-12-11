// The Action Queue: its rules (utils/action-queue.js) and its staff-only API
// (routes/action-queue.js), in-process on the fake Supabase.
//
//   node --test tests/action-queue.test.js

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

process.env.ADMIN_EMAILS = "kyron@toj.test";

const express = require("express");
const session = require("express-session");
const Q = require("../utils/action-queue");
const { setSupabase } = require("../utils/supabase");
const { fakeSupabase } = require("./helpers/fake-supabase");
const router = require("../routes/action-queue");

const row = (over = {}) => ({
  id: 1, title: "Send the crew brief", detail: null, action: null, draft: null, area: "Pylon / GFS", kind: "Email",
  mode: "ask", chat_yes: false, undoable: true, money: null, minor: false, due: null, source: null,
  draft_type: null, approve_label: null, status: "waiting", decided_at: null, decided_by: null,
  note: null, result: null, result_at: null, created_by: "agent", created_at: "2026-12-11T12:00:00Z", updated_at: "2026-12-11T12:00:00Z",
  ...over,
});

// ── The rules ────────────────────────────────────────────────────────────
test("a row reads as the page's item, named by its number", () => {
  const it = Q.toItem(row({ id: 26, chat_yes: true, undoable: null, draft_type: "Crew request" }));
  assert.equal(it.ask, "ASK-26");
  assert.equal(it.chatYes, true);
  assert.equal(it.undoable, null, "unknown stays unknown, never counted as undoable");
  assert.equal(it.draftType, "Crew request");
  assert.equal(it.created, "2026-12-11T12:00:00Z");
});

test("only low-risk waiting items can be approved in a batch", () => {
  assert.equal(Q.canBulk(row()), true);
  for (const over of [{ undoable: false }, { undoable: null }, { minor: true }, { money: "$30" }, { chat_yes: true }, { mode: "always" }, { status: "held" }])
    assert.equal(Q.canBulk(row(over)), false, JSON.stringify(over));
});

test("the page approves or declines a waiting item, with a cleaned note", () => {
  const now = new Date("2026-12-11T20:00:00Z");
  const d = Q.decision(row(), { status: "approved", note: "  go\u0007 ahead " }, "kyron@toj.test", now);
  assert.deepEqual(d, { from: "waiting", patch: { status: "approved", decided_at: now.toISOString(), decided_by: "kyron@toj.test", note: "go ahead" } });
  assert.equal(Q.decision(row(), { status: "declined" }, "k", now).patch.note, null);
});

test("a decision can be undone until a result is in; results belong to the agents", () => {
  assert.deepEqual(Q.decision(row({ status: "approved", decided_at: "x", decided_by: "k" }), { status: "waiting" }, "k").patch,
    { status: "waiting", decided_at: null, decided_by: null, note: null });
  assert.equal(Q.decision(row({ status: "approved", decided_at: "x", decided_by: "k", result_at: "y" }), { status: "waiting" }, "k").error, "not_undoable");
  assert.equal(Q.decision(row({ status: "done" }), { status: "waiting" }, "k").error, "not_undoable");
  assert.equal(Q.decision(row({ status: "approved", decided_at: "x", decided_by: "k" }), { status: "declined" }, "k").error, "already_decided");
  for (const s of ["done", "held", "failed", "", undefined]) assert.equal(Q.decision(row(), { status: s }, "k").error, "invalid_status");
  assert.equal(Q.decision(row(), { status: "approved", note: "x".repeat(501) }, "k").error, "note_too_long");
  assert.equal(Q.decision(row(), { status: "approved", note: { a: 1 } }, "k").error, "invalid_note");
});

test("the page changes only its switches and the money limit; Kyron's other settings pass through", () => {
  const cur = { nightShift: "on", quietHours: { start: "23:00", end: "06:00" }, ghlSync: "tell", moneyLimit: 100 };
  const s = Q.settingsAfter(cur, { ghlSync: "ask", moneyLimit: 250, nightShift: "off", evil: 1 }, "kyron@toj.test", new Date("2026-12-11T20:00:00Z"));
  assert.equal(s.value.ghlSync, "ask");
  assert.equal(s.value.moneyLimit, 250);
  assert.equal(s.value.nightShift, "on", "not one of the page's switches");
  assert.deepEqual(s.value.quietHours, { start: "23:00", end: "06:00" });
  assert.equal(s.value.evil, undefined);
  assert.equal(s.value.updatedBy, "kyron@toj.test");
  assert.equal(Q.settingsAfter(cur, { ghlSync: "always" }).error, "invalid_ghlSync");
  assert.equal(Q.settingsAfter(cur, { scoutFollowups: "ask" }).error, "invalid_scoutFollowups", "this one has no ask option");
  for (const v of [-1, 1.5, "200", 1e9]) assert.equal(Q.settingsAfter(cur, { moneyLimit: v }).error, "invalid_moneyLimit");
  assert.equal(Q.settingsAfter(cur, { nightShift: "off" }).error, "nothing_to_change");
  assert.equal(Q.settingsAfter(cur, []).error, "invalid_settings");
});

test("days are counted in Eastern time", () => {
  assert.equal(Q.easternDay(new Date("2026-12-12T03:30:00Z")), "2026-12-11", "10:30 PM Eastern is still the 11th");
  assert.equal(Q.easternDay(new Date("2026-12-12T05:30:00Z")), "2026-12-12");
  assert.equal(Q.addDays("2026-12-01", -6), "2026-11-25");
});

// ── The API ──────────────────────────────────────────────────────────────
let server, base, sb;
async function call(method, p, body, cookie, type = "application/json") {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["Content-Type"] = type;
  const r = await fetch(base + p, { method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => null), cookie: r.headers.get("set-cookie") };
}
async function signIn(email = "kyron@toj.test", role = "admin") {
  return (await call("POST", "/__test/session", { email, role })).cookie.split(";")[0];
}
function seed() {
  sb = fakeSupabase({
    action_queue: [
      row({ id: 1, title: "Low-risk tidy" }),
      row({ id: 2, title: "Send the handoff email", mode: "always", chat_yes: true, undoable: false }),
      row({ id: 3, title: "Already approved", status: "approved", decided_at: "2026-12-10T12:00:00Z", decided_by: "kyron@toj.test", updated_at: "2026-12-10T12:00:00Z" }),
      row({ id: 4, title: "Approved and run", status: "approved", decided_at: "2026-12-10T12:00:00Z", decided_by: "kyron@toj.test", result: "Sent", result_at: "2026-12-10T13:00:00Z" }),
      row({ id: 5, title: "Pay the scout", money: "$30" }),
    ],
    action_log: [
      { id: 1, day: Q.easternDay(), at: new Date().toISOString(), area: "Company", what: "Autopilot: nothing new." },
      { id: 2, day: "2026-01-01", at: "2026-01-01T12:00:00Z", area: "Company", what: "Too old to show" },
    ],
    action_briefs: [
      { id: 1, run: "morning", at: "2026-12-10T12:35:00Z", headline: "Old brief", lines: [] },
      { id: 2, run: "friday", at: "2026-12-11T19:58:00Z", headline: "Tampa needs crew", lines: [{ area: "Pylon / GFS", text: "0 of 2 crew", tone: "action" }] },
    ],
    action_settings: [{ key: "autonomy", value: { ghlSync: "tell", nightShift: "on", moneyLimit: 100 } }],
  }, { serial: ["action_queue", "action_log", "action_briefs"] });
  setSupabase(sb);
}

before(async () => {
  const app = express();
  app.use(express.json());
  app.use(session({ secret: "test", resave: false, saveUninitialized: false }));
  app.post("/__test/session", (req, res) => { req.session.userEmail = req.body.email; req.session.userRole = req.body.role; res.json({ ok: true }); });
  app.use("/api/action-queue", router);
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); setSupabase(null); });
beforeEach(seed);

test("staff only: signed out, a non-staff account and a self-registered listed email are all refused", async () => {
  assert.equal((await call("GET", "/api/action-queue")).status, 401);
  assert.equal((await call("GET", "/api/action-queue", undefined, await signIn("someone@else.test", "admin"))).status, 403);
  assert.equal((await call("GET", "/api/action-queue", undefined, await signIn("kyron@toj.test", "creator"))).status, 403);
  assert.equal((await call("POST", "/api/action-queue/items/1/decide", { status: "approved" }, await signIn("someone@else.test", "admin"))).status, 403);
});

test("the page reads waiting items, the latest brief, this week's log and the settings", async () => {
  const r = await call("GET", "/api/action-queue", undefined, await signIn());
  assert.equal(r.status, 200);
  const waiting = r.data.items.filter((i) => i.status === "waiting").map((i) => i.ask).sort();
  assert.deepEqual(waiting, ["ASK-1", "ASK-2", "ASK-5"]);
  assert.equal(r.data.brief.headline, "Tampa needs crew");
  assert.deepEqual(r.data.log.map((e) => e.what), ["Autopilot: nothing new."]);
  assert.equal(r.data.settings.ghlSync, "tell");
  assert.equal(r.data.settings.scoutFollowups, "tell", "defaults fill the gaps");
  assert.deepEqual(r.data.bulkIds, [1]);
});

test("approve, then undo; a second decision on the same item is refused", async () => {
  const c = await signIn();
  let r = await call("POST", "/api/action-queue/items/1/decide", { status: "approved", note: "fine" }, c);
  assert.equal(r.status, 200);
  assert.equal(r.data.item.status, "approved");
  assert.equal(r.data.item.decidedBy, "kyron@toj.test");
  assert.equal(r.data.item.note, "fine");
  r = await call("POST", "/api/action-queue/items/1/decide", { status: "declined" }, c);
  assert.deepEqual([r.status, r.data.error], [409, "already_decided"]);
  r = await call("POST", "/api/action-queue/items/1/decide", { status: "waiting" }, c);
  assert.equal(r.data.item.status, "waiting");
  assert.equal(r.data.item.decidedAt, null);
  r = await call("POST", "/api/action-queue/items/4/decide", { status: "waiting" }, c);
  assert.deepEqual([r.status, r.data.error], [409, "not_undoable"]);
});

test("writes take JSON only, and unknown items are not found", async () => {
  const c = await signIn();
  assert.equal((await call("POST", "/api/action-queue/items/1/decide", "status=approved", c, "application/x-www-form-urlencoded")).status, 415);
  assert.equal((await call("POST", "/api/action-queue/items/999/decide", { status: "approved" }, c)).status, 404);
  assert.equal((await call("POST", "/api/action-queue/items/abc/decide", { status: "approved" }, c)).status, 404);
  assert.equal((await call("POST", "/api/action-queue/items/1/decide", { status: "done" }, c)).status, 400);
});

test("a batch approves only the low-risk items, even if the page sends others", async () => {
  const r = await call("POST", "/api/action-queue/bulk-approve", { ids: [1, 2, 3, 5] }, await signIn());
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.approved, [1]);
  assert.deepEqual(r.data.skipped.sort(), [2, 3, 5]);
  const rows = (await sb.from("action_queue").select("*").in("id", [2, 5])).data;
  assert.ok(rows.every((x) => x.status === "waiting"), "the email and the money item still wait");
  for (const ids of [[], ["1"], [0], Array.from({ length: 101 }, (_, i) => i + 1)])
    assert.equal((await call("POST", "/api/action-queue/bulk-approve", { ids }, await signIn())).status, 400);
});

test("settings: a switch and the money limit save; the rest of Kyron's settings stay", async () => {
  const c = await signIn();
  let r = await call("POST", "/api/action-queue/settings", { ghlSync: "ask", moneyLimit: 300 }, c);
  assert.equal(r.status, 200);
  assert.equal(r.data.settings.ghlSync, "ask");
  const stored = (await sb.from("action_settings").select("*").eq("key", "autonomy").single()).data;
  assert.equal(stored.value.nightShift, "on");
  assert.equal(stored.value.moneyLimit, 300);
  assert.equal(stored.updated_by, "kyron@toj.test");
  r = await call("POST", "/api/action-queue/settings", { ghlSync: "yolo" }, c);
  assert.deepEqual([r.status, r.data.error], [400, "invalid_ghlSync"]);
});

test("with no database the page says so instead of showing an empty queue", async () => {
  const c = await signIn();
  setSupabase(false);
  assert.deepEqual((await call("GET", "/api/action-queue", undefined, c)).data, { error: "storage_unavailable" });
  assert.equal((await call("POST", "/api/action-queue/items/1/decide", { status: "approved" }, c)).status, 503);
});

// ── The one-time import from the artifact ───────────────────────────────
const { toSql } = require("../scripts/import-action-queue");
test("the import keeps ASK numbers, quotes text safely and leaves Pylon CRM items behind", () => {
  const r = toSql({
    queue: [
      { id: "ask-3", data: { ask: "ASK-3", title: "Coach's crew brief", status: "waiting", decidedAt: "2026-12-01T00:00:00Z", decidedBy: "k", due: "Dec 19", created: "2026-11-23T20:30:00Z" } },
      { id: "ask-9", data: { ask: "ASK-9", title: "Send the club handoff", source: "Pylon Pipedrive agent", status: "waiting" } },
      { id: "ask-12", data: { title: "Repos private", status: "approved", decidedAt: "2026-12-11T18:48:47Z", due: "2026-12-12" } },
    ],
  }, new Date("2026-12-11T20:00:00Z"));
  assert.equal(r.items, 2);
  assert.deepEqual(r.skipped, ["ask-9: Pylon CRM"]);
  assert.match(r.sql, /values \(3, 'Coach''s crew brief'/);
  assert.match(r.sql, /'Due: Dec 19'/, "a due date that isn't a date goes into the note");
  assert.doesNotMatch(r.sql, /club handoff/);
  assert.match(r.sql, /values \(12, 'Repos private'.*'approved', '2026-12-11T18:48:47.000Z', 'unknown'/);
});
