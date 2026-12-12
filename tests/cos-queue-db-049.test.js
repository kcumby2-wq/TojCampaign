// Migrations 048 to 050 in a real Postgres: Claude's pick, owner and date on
// each item, the status time and history the database keeps, the runs'
// reports, the new area and run, and the old tables gone. The routes run
// against them. Made-up items only.
//
// Needs a throwaway Postgres: TEST_DATABASE_URL=postgres://… node --test tests/
// Works in its own schema (gfs_cos_queue2_test), which it DROPS and recreates.
// Never point it at a real database.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const express = require("express");
const session = require("express-session");

const URL_ = process.env.TEST_DATABASE_URL;
const S = "gfs_cos_queue2_test";

if (!URL_) {
  test("migrations 048 to 050 on Postgres (skipped: set TEST_DATABASE_URL to a throwaway Postgres)", { skip: true }, () => {});
  return;
}

process.env.ADMIN_EMAILS = "kyron@example.com";
const { makeSchema, pgSupabase } = require("./helpers/pg-supabase");
const { setSupabase } = require("../utils/supabase");
const Q = require("../utils/cos-queue");

let pool, server, base;
const q = async (sql, params) => (await pool.query(sql, params)).rows;
const file = (f) => fs.readFileSync(path.join(__dirname, "..", "db", "migrations", f), "utf8").replace(/public\./g, `${S}.`);
async function refused(sql, params, pattern) {
  try {
    await q(sql, params);
  } catch (e) {
    if (pattern) assert.match(e.message + " " + (e.constraint || ""), pattern, `expected ${pattern}, got: ${e.message}`);
    return;
  }
  assert.fail(`expected a refusal: ${sql} ${JSON.stringify(params || [])}`);
}

before(async () => {
  pool = await makeSchema(URL_, S, ["047_cos_queue.sql", "048_action_queue.sql"]);
  // A row copied before 049, to see it start its history and status time.
  await q(`insert into cos_queue (ask, title, status, item_created_at, synced_by) values ('ASK-5', 'Copied before 049', 'approved', '2026-11-23T15:00:00Z', 'evening')`);
  for (const f of ["049_cos_queue_more.sql", "049_cos_queue_more.sql", "050_drop_action_queue.sql", "050_drop_action_queue.sql", "052_workspaces.sql"]) await pool.query(file(f)); // safe to run twice
  setSupabase(pgSupabase(pool, S));
  const app = express();
  app.use(express.json());
  app.use(session({ secret: "cos-db-049-test", resave: false, saveUninitialized: false }));
  app.post("/test-login", (req, res) => { req.session.userEmail = req.body.email; req.session.userRole = req.body.role; res.json({ ok: true }); });
  app.use("/api/cos-queue", require("../routes/cos-queue"));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server && server.close();
  setSupabase(null);
  if (pool) await pool.end();
});

test("the old admin tables are gone; the queue's tables stay", async () => {
  const t = await q(`select tablename from pg_tables where schemaname = $1 and (tablename like 'cos%' or tablename like 'action%') order by 1`, [S]);
  // cos_shares is migration 052's (campaign workspaces), applied here too.
  assert.deepEqual(t.map((r) => r.tablename), ["cos_decisions", "cos_queue", "cos_queue_events", "cos_runs", "cos_shares"]);
  const f = await q(`select proname from pg_proc where pronamespace = $1::regnamespace and (proname like 'cos%' or proname like 'action%') order by 1`, [S]);
  assert.deepEqual(f.map((r) => r.proname), ["cos_queue_log", "cos_queue_status_at"]);
});

test("rows copied before 049 start their history and keep when they were added", async () => {
  const [r] = await q(`select status_at from cos_queue where ask = 'ASK-5'`);
  assert.equal(new Date(r.status_at).toISOString(), "2026-11-23T15:00:00.000Z");
  // A new row keeps a blank status time: the app reads when it was added.
  await q(`insert into cos_queue (ask, title, item_created_at) values ('ASK-6', 'New', '2026-12-01T15:00:00Z')`);
  assert.equal((await q(`select status_at from cos_queue where ask = 'ASK-6'`))[0].status_at, null);
  const ev = await q(`select what, to_value, by_run from cos_queue_events where ask = 'ASK-5'`);
  assert.deepEqual(ev, [{ what: "added", to_value: "approved", by_run: null }]);
});

test("the new fields: Claude's pick needs words, an owner is short, Sky's the Limit and the answer run are allowed", async () => {
  await q(`insert into cos_queue (ask, title, area, synced_by, pick, pick_answer, owner, eta) values ('ASK-40', 'Retreat staff', 'Sky''s the Limit', 'answers', 'Yes: two coaches are enough', 'yes', 'night shift', '2026-12-18')`);
  await refused(`insert into cos_queue (ask, title, pick_answer) values ('ASK-41', 'x', 'yes')`, [], /cos_queue_pick_chk/);
  await refused(`insert into cos_queue (ask, title, pick, pick_answer) values ('ASK-41', 'x', 'Park it', 'park')`, [], /cos_queue_pick_chk/);
  await refused(`insert into cos_queue (ask, title, pick) values ('ASK-41', 'x', repeat('a', 301))`, [], /cos_queue_pick_chk/);
  await refused(`insert into cos_queue (ask, title, owner) values ('ASK-41', 'x', repeat('a', 61))`, [], /cos_queue_owner_chk/);
  await refused(`insert into cos_queue (ask, title, area) values ('ASK-41', 'x', 'TXHS Outlet')`, [], /cos_queue_area_check/);
  await refused(`insert into cos_queue (ask, title, synced_by) values ('ASK-41', 'x', 'someone')`, [], /cos_queue_synced_by_check/);
  await q(`insert into cos_decisions (ask, decision, decided_by, taken_at, taken_by) values ('ASK-40', 'yes', 'kyron@example.com', now(), 'answers')`);
});

test("history and status time: each change is kept with the run that made it", async () => {
  await q(`insert into cos_queue (ask, title, status, item_created_at, synced_by) values ('ASK-50', 'A decision', 'waiting', '2026-12-01T15:00:00Z', 'morning')`);
  // The agents' upsert, as docs/cos-queue.md gives it: approved by the
  // evening run, with the Action Queue's decidedAt as the status time.
  const upsert = (status, extra, by) => q(
    `insert into cos_queue (ask, title, status, owner, eta, pick, status_at, synced_by) values ('ASK-50', 'A decision', $1, $2, $3, $4, $5, $6)
     on conflict (ask) do update set title = excluded.title, status = excluded.status, owner = excluded.owner, eta = excluded.eta, pick = excluded.pick,
       status_at = excluded.status_at, synced_by = excluded.synced_by, synced_at = now()`,
    [status, extra.owner || null, extra.eta || null, extra.pick || null, extra.status_at || null, by]);
  await upsert("approved", { owner: "night shift", eta: "2026-12-14", status_at: "2026-12-10T22:40:00Z" }, "evening");
  // A run that leaves the status time out keeps it.
  await upsert("approved", { owner: "night shift", eta: "2026-12-14" }, "night");
  let [r] = await q(`select status_at from cos_queue where ask = 'ASK-50'`);
  assert.equal(new Date(r.status_at).toISOString(), "2026-12-10T22:40:00.000Z");
  // Done, with no time given: the database stamps it.
  await upsert("done", { owner: "night shift", eta: "2026-12-14" }, "night");
  [r] = await q(`select status_at from cos_queue where ask = 'ASK-50'`);
  assert.ok(Date.now() - new Date(r.status_at).getTime() < 60000);
  const ev = await q(`select what, from_value, to_value, by_run from cos_queue_events where ask = 'ASK-50' order by id`);
  assert.deepEqual(ev.map((e) => [e.what, e.from_value, e.to_value, e.by_run]), [
    ["added", null, "waiting", "morning"],
    ["status", "waiting", "approved", "evening"],
    ["owner", null, "night shift", "evening"],
    ["eta", null, "2026-12-14", "evening"],
    ["status", "approved", "done", "night"],
  ]);
});

test("the doc's upsert: a run without a pick or owner keeps the last; they go when the status moves on", async () => {
  const doc = fs.readFileSync(path.join(__dirname, "..", "docs", "cos-queue.md"), "utf8");
  const sql = doc.match(/```sql\n(insert into public\.cos_queue [\s\S]*?)```/)[1].replace(/public\./g, `${S}.`);
  // The doc's example row, with the fields this test moves.
  const copy = (over) => {
    let q2 = sql;
    for (const [from, to] of over) q2 = q2.replace(from, to);
    return q(q2);
  };
  const PICK = "$$Yes: ask the two vetted crew from the Dallas stop first$$, 'yes', null, null, null, null";
  await copy([]); // waiting, with a pick, by the morning brief
  let [r] = await q(`select pick, pick_answer, owner, synced_by from cos_queue where ask = 'ASK-25'`);
  assert.equal(r.pick_answer, "yes");
  // The answer run copies with no pick: the pick stays.
  await copy([[PICK, "null, null, null, null, null, null"], ["now(), 'morning'", "now(), 'answers'"]]);
  [r] = await q(`select pick, pick_answer, synced_by from cos_queue where ask = 'ASK-25'`);
  assert.equal(r.pick, "Yes: ask the two vetted crew from the Dallas stop first");
  assert.equal(r.synced_by, "answers");
  // Approved, with an owner: the pick goes, the owner comes.
  await copy([["'fire', 1, 'waiting'", "'fire', 1, 'approved'"], [PICK, "null, null, 'night shift', '2026-12-14', null, null"]]);
  [r] = await q(`select pick, pick_answer, owner, eta from cos_queue where ask = 'ASK-25'`);
  assert.deepEqual([r.pick, r.pick_answer, r.owner, r.eta], [null, null, "night shift", "2026-12-14"]);
  // A run with no owner keeps it; done clears it.
  await copy([["'fire', 1, 'waiting'", "'fire', 1, 'approved'"], [PICK, "null, null, null, null, null, null"]]);
  assert.equal((await q(`select owner from cos_queue where ask = 'ASK-25'`))[0].owner, "night shift");
  await copy([["'fire', 1, 'waiting'", "'fire', 1, 'done'"], [PICK, "null, null, null, null, null, null"]]);
  [r] = await q(`select owner, eta from cos_queue where ask = 'ASK-25'`);
  assert.deepEqual([r.owner, r.eta], [null, null]);
});

test("a run's report: checked, and a missed run is noted once", async () => {
  await q(`insert into cos_runs (run, started_at, ok, carried, copied, skipped, note) values ('night', now() - interval '20 minutes', true, 1, 29, 0, null)`);
  await refused(`insert into cos_runs (run, started_at) values ('someone', now())`, [], /cos_runs_run_check/);
  await refused(`insert into cos_runs (run, started_at, note) values ('night', now(), repeat('a', 301))`, [], /cos_runs_note_check/);
  await refused(`insert into cos_runs (run, started_at, finished_at) values ('night', now(), now() - interval '1 hour')`, [], /cos_runs_times_chk/);
  await q(`insert into cos_runs (run, started_at, finished_at, ok, missed) values ('answers', '2026-12-14T17:23:00Z', '2026-12-14T17:23:00Z', false, true)`);
  await refused(`insert into cos_runs (run, started_at, finished_at, ok, missed) values ('answers', '2026-12-14T17:23:00Z', '2026-12-14T17:23:00Z', false, true)`, [], /cos_runs_missed_once_idx/);
});

test("service role only, the new tables too", async () => {
  const pol = await q(`select tablename, roles::text from pg_policies where schemaname = $1 and tablename like 'cos%' order by tablename`, [S]);
  assert.deepEqual(pol.map((p) => [p.tablename, p.roles]), [["cos_decisions", "{service_role}"], ["cos_queue", "{service_role}"], ["cos_queue_events", "{service_role}"], ["cos_runs", "{service_role}"], ["cos_shares", "{service_role}"]]);
  const rls = await q(`select relname, relrowsecurity from pg_class where relnamespace = $1::regnamespace and relkind = 'r' and relname like 'cos%'`, [S]);
  assert.ok(rls.every((r) => r.relrowsecurity));
});

test("the routes against the real tables: pick, history, health, items", async () => {
  let cookie = "";
  const call = async (p, { method = "GET", body } = {}) => {
    const r = await fetch(base + p, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get("set-cookie");
    if (sc) cookie = sc.split(";")[0];
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  await call("/test-login", { method: "POST", body: { email: "kyron@example.com", role: "admin" } });
  await q(`insert into cos_queue (ask, title, status, pick, pick_answer, synced_by) values ('ASK-60', 'Buy the backup drive?', 'waiting', 'Yes: the $89 one is enough', 'yes', 'morning')`);
  const list = await call("/api/cos-queue");
  assert.equal(list.status, 200);
  const it = Object.values(list.json.groups).flat().find((x) => x.ask === "ASK-60");
  assert.equal(it.pick_answer, "yes");
  const go = await call("/api/cos-queue/ASK-60/decision", { method: "POST", body: { pick: true } });
  assert.equal(go.status, 201);
  assert.equal(go.json.decision.note, "Went with Claude's pick: Yes: the $89 one is enough");
  const one = await call("/api/cos-queue/ASK-50");
  assert.deepEqual(one.json.history.map((h) => h.what), ["added", "status", "owner", "eta", "status"]);
  const health = await call("/api/cos-queue/health");
  assert.equal(health.status, 200);
  assert.equal(health.json.reporting, true);
  assert.ok(health.json.recent.some((r) => r.run === "night" && r.copied === 29));
  assert.equal(health.json.pending.count, 1);
  const all = await call("/api/cos-queue/items");
  assert.ok(all.json.items.some((x) => x.ask === "ASK-50" && x.status === "done"));
  // Kyron's answers only: a staff account sees but can't answer.
  await call("/test-login", { method: "POST", body: { email: "kyron@example.com", role: "staff" } });
  assert.equal((await call("/api/cos-queue/ASK-60/decision", { method: "POST", body: { decision: "no" } })).status, 403);
  assert.equal(Q.canDecide("kyron@example.com", "admin"), true);
});
