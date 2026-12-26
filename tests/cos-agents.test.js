// The Agents room: how each agent is doing (utils/cos-agents.js) and the
// read-only routes (routes/cos-agents.js), in-process on the fake Supabase.
//
//   node --test tests/cos-agents.test.js

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

process.env.ADMIN_EMAILS = "kyron@toj.test";

const express = require("express");
const session = require("express-session");
const A = require("../utils/cos-agents");
const { setSupabase } = require("../utils/supabase");
const { fakeSupabase } = require("./helpers/fake-supabase");
const router = require("../routes/cos-agents");

const NOW = new Date("2026-12-12T15:00:00Z");
const hrs = (n) => new Date(NOW.getTime() + n * 3600e3).toISOString();
const sched = (id, x = {}) => ({ id, kind: "scheduled", name: "Agent " + id, state: "on", last_status: "ok", last_run_at: hrs(-10), next_run_at: hrs(14), synced_at: hrs(-8), ...x });

test("one failure that runs again soon asks for nobody; two in a row, or no next run in sight, do", () => {
  const soon = new Date(NOW.getTime() + 864e5).toISOString(), far = new Date(NOW.getTime() + 20 * 864e5).toISOString(), gone = new Date(NOW.getTime() - 11 * 36e5).toISOString();
  const f = (x) => A.health(sched("trig_cccccccc1", { last_status: "failed", fails: 1, next_run_at: soon, ...x }), NOW);
  assert.equal(f({}), "retry");
  assert.equal(f({ fails: 2 }), "failed");
  assert.equal(f({ next_run_at: far }), "failed", "three weeks is too long to wait and see");
  assert.equal(f({ next_run_at: null }), "failed");
  assert.equal(f({ next_run_at: gone }), "failed", "it missed the run that would have fixed it");
  assert.equal(f({ fails: undefined }), "failed", "an uncounted failure is shown, not hidden");
  const v = A.view([sched("trig_cccccccc1", { last_status: "failed", fails: 1, next_run_at: soon })], NOW);
  assert.deepEqual([v.needs_you, v.counts.retry], [0, 1]);
});

test("health: failed, late, not yet run, fine, paused, deleted, console", () => {
  assert.equal(A.health(sched("trig_aaaaaaaa1", { last_status: "failed" }), NOW), "failed");
  assert.equal(A.health(sched("trig_aaaaaaaa2", { next_run_at: hrs(-3), synced_at: hrs(0) }), NOW), "late");
  assert.equal(A.health(sched("trig_aaaaaaaa2", { next_run_at: hrs(-3) }), NOW), "ok", "due since the list was last checked: nobody has looked yet");
  assert.equal(A.health(sched("trig_aaaaaaaa3", { next_run_at: hrs(-1) }), NOW), "ok", "an hour past is not late yet");
  assert.equal(A.health(sched("trig_aaaaaaaa4", { last_run_at: null, last_status: null }), NOW), "not_yet");
  assert.equal(A.health(sched("trig_aaaaaaaa5", { state: "paused", last_status: "failed" }), NOW), "paused");
  assert.equal(A.health(sched("trig_aaaaaaaa6", { state: "gone" }), NOW), "gone");
  assert.equal(A.health({ id: "console:toj-agents", kind: "console", state: "on" }, NOW), "console");
});

test("view: the ones needing you first, then by next run, counts and staleness", () => {
  const v = A.view([
    { id: "console:x", kind: "console", name: "Console", state: "on" },
    sched("trig_bbbbbbbb1", { name: "Later", next_run_at: hrs(20) }),
    sched("trig_bbbbbbbb2", { name: "Sooner", next_run_at: hrs(2) }),
    sched("trig_bbbbbbbb3", { name: "Broken", last_status: "failed" }),
    sched("trig_bbbbbbbb4", { name: "Off", state: "paused" }),
  ], NOW);
  assert.deepEqual(v.agents.map((a) => a.name), ["Broken", "Sooner", "Later", "Off", "Console"]);
  assert.equal(v.needs_you, 1);
  assert.equal(v.counts.ok, 2);
  assert.equal(v.stale, false);
  assert.equal(v.agents[0].label, "Last run failed");
  assert.equal(A.view([sched("trig_cccccccc1", { synced_at: hrs(-40) })], NOW).stale, true);
  assert.equal(A.view([{ id: "console:x", kind: "console", name: "C", state: "on" }], NOW).stale, true, "no sync yet");
});

// ── The routes ─────────────────────────────────────────────────────────
let server, base;
async function call(path, cookie) {
  const r = await fetch(base + path, { headers: cookie ? { Cookie: cookie } : {} });
  let data = null;
  try { data = await r.json(); } catch { data = null; }
  return { status: r.status, data, cookie: r.headers.get("set-cookie") };
}
async function as(email, role) {
  const r = await fetch(base + "/__test/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, role }) });
  return r.headers.get("set-cookie").split(";")[0];
}

before(async () => {
  const app = express();
  app.use(express.json());
  app.use(session({ secret: "cos-agents-test", resave: false, saveUninitialized: false }));
  app.post("/__test/session", (req, res) => { req.session.userEmail = req.body.email; req.session.userRole = req.body.role; res.json({ ok: true }); });
  app.use("/api/cos-agents", router);
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server && server.close(); setSupabase(null); });
beforeEach(() => {
  setSupabase(fakeSupabase({
    cos_agents: [
      { id: "console:toj-agents", kind: "console", name: "TOJ Agents", state: "on", open_href: "/admin/agents.html" },
      { id: "trig_01KCh6etb4rWfhoMh2bRwAMk", kind: "scheduled", name: "Morning brief", state: "on", last_status: "failed", last_run_at: new Date().toISOString(), next_run_at: new Date(Date.now() + 864e5).toISOString(), synced_at: new Date().toISOString() },
    ],
  }));
});

test("signed out and non-staff can't open the room", async () => {
  assert.equal((await call("/api/cos-agents")).status, 401);
  const ana = await as("ana@toj.test", "user");
  assert.equal((await call("/api/cos-agents", ana)).status, 403);
});

test("staff get every agent, the failed one first", async () => {
  const me = await as("kyron@toj.test", "admin");
  const r = await call("/api/cos-agents", me);
  assert.equal(r.status, 200);
  assert.equal(r.data.set_up, true);
  assert.deepEqual(r.data.agents.map((a) => a.name), ["Morning brief", "TOJ Agents"]);
  assert.equal(r.data.needs_you, 1);
  assert.equal(r.data.agents[0].synced_at, undefined, "sync bookkeeping stays on the server");
});

test("one agent, a bad id, and an unknown one", async () => {
  const me = await as("kyron@toj.test", "admin");
  const one = await call("/api/cos-agents/console%3Atoj-agents", me);
  assert.equal(one.status, 200);
  assert.equal(one.data.agent.health, "console");
  assert.equal((await call("/api/cos-agents/..%2Fetc", me)).status, 400);
  assert.equal((await call("/api/cos-agents/console%3Anope", me)).status, 404);
});

test("before migration 051 the room says it isn't set up", async () => {
  const missing = { code: "PGRST205", message: "Could not find the table 'public.cos_agents' in the schema cache" };
  setSupabase({ from: () => { const q = { select: () => q, eq: () => q, limit: () => q, maybeSingle: () => q, then: (ok) => ok({ data: null, error: missing }) }; return q; } });
  const me = await as("kyron@toj.test", "admin");
  const r = await call("/api/cos-agents", me);
  assert.equal(r.status, 200);
  assert.equal(r.data.set_up, false);
});
