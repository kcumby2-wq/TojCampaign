// Migrations 051 and 062 in a real Postgres: the Agents room's table, its
// checks, the count of failures in a row, and the route reading it. Made-up agents only.
//
// Needs a throwaway Postgres: TEST_DATABASE_URL=postgres://… node --test tests/
// Works in its own schema (gfs_cos_agents_test), which it DROPS and recreates.
// Never point it at a real database.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const express = require("express");
const session = require("express-session");

const URL_ = process.env.TEST_DATABASE_URL;
const S = "gfs_cos_agents_test";

if (!URL_) {
  test("migration 051 on Postgres (skipped: set TEST_DATABASE_URL to a throwaway Postgres)", { skip: true }, () => {});
  return;
}

process.env.ADMIN_EMAILS = "kyron@example.com";
const { makeSchema, pgSupabase } = require("./helpers/pg-supabase");
const { setSupabase } = require("../utils/supabase");

let pool, server, base;
const q = async (sql, params) => (await pool.query(sql, params)).rows;
const FILES = ["051_cos_agents.sql", "061_studio_slate.sql", "062_studio_picks.sql"];
const apply = async () => { for (const f of FILES) await pool.query(fs.readFileSync(path.join(__dirname, "..", "db", "migrations", f), "utf8").replace(/public\./g, `${S}.`)); };
async function refused(sql, params, pattern) {
  try { await q(sql, params); } catch (e) {
    assert.match(e.message + " " + (e.constraint || ""), pattern, `expected ${pattern}, got: ${e.message}`);
    return;
  }
  assert.fail(`expected a refusal: ${sql}`);
}

before(async () => {
  pool = await makeSchema(URL_, S, FILES);
  await apply(); // safe to run twice
  setSupabase(pgSupabase(pool, S));
  const app = express();
  app.use(express.json());
  app.use(session({ secret: "cos-agents-db-test", resave: false, saveUninitialized: false }));
  app.post("/test-login", (req, res) => { req.session.userEmail = req.body.email; req.session.userRole = req.body.role; res.json({ ok: true }); });
  app.use("/api/cos-agents", require("../routes/cos-agents"));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server && server.close();
  setSupabase(null);
  if (pool) await pool.end();
});

test("the five consoles are seeded once, even when run twice", async () => {
  const rows = await q(`select id, kind from ${S}.cos_agents order by id`);
  assert.equal(rows.length, 5);
  assert.ok(rows.every((r) => r.kind === "console"));
});

test("the table refuses bad ids, kinds, states, statuses and links", async () => {
  await refused(`insert into ${S}.cos_agents (id, kind, name) values ('nope', 'scheduled', 'x')`, [], /cos_agents_id_check/);
  await refused(`insert into ${S}.cos_agents (id, kind, name) values ('trig_abcdefgh12', 'robot', 'x')`, [], /cos_agents_kind_check/);
  await refused(`insert into ${S}.cos_agents (id, kind, name, state) values ('trig_abcdefgh12', 'scheduled', 'x', 'deleted')`, [], /cos_agents_state_check/);
  await refused(`insert into ${S}.cos_agents (id, kind, name, last_status) values ('trig_abcdefgh12', 'scheduled', 'x', 'great')`, [], /cos_agents_last_status_check/);
  await refused(`insert into ${S}.cos_agents (id, kind, name, open_href) values ('trig_abcdefgh12', 'scheduled', 'x', 'https://evil.example')`, [], /cos_agents_open_href_check/);
  await refused(`insert into ${S}.cos_agents (id, kind, name) values ('trig_abcdefgh12', 'scheduled', '')`, [], /cos_agents_name_check/);
});

test("the sync's upsert, then the route reads it with the failed run first", async () => {
  await q(`insert into ${S}.cos_agents (id, kind, name, schedule, state, last_status, last_run_at, next_run_at, synced_at)
           values ('trig_abcdefgh12', 'scheduled', 'Night shift', 'Daily 3:13 AM', 'on', 'failed', now() - interval '3 hours', now() + interval '21 hours', now())
           on conflict (id) do update set last_status = excluded.last_status`);
  const login = await fetch(base + "/test-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "kyron@example.com", role: "admin" }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const r = await (await fetch(base + "/api/cos-agents", { headers: { Cookie: cookie } })).json();
  assert.equal(r.set_up, true);
  assert.equal(r.agents[0].name, "Night shift");
  assert.equal(r.agents[0].health, "retry", "one failure, and it runs again tomorrow");
  assert.equal(r.agents.length, 6);
  assert.equal(r.stale, false);
});

test("failures in a row are counted once each, however often the list is refreshed", async () => {
  const sync = (status, hoursAgo) => q(`insert into ${S}.cos_agents (id, kind, name, state, last_status, last_run_at) values ('trig_countfails1', 'scheduled', 'Counter', 'on', $1, date_trunc('hour', now()) - $2 * interval '1 hour')
    on conflict (id) do update set last_status = excluded.last_status, last_run_at = excluded.last_run_at returning fails`, [status, hoursAgo]).then((r) => r[0].fails);
  assert.equal(await sync("ok", 90), 0);
  assert.equal(await sync("failed", 72), 1);
  assert.equal(await sync("failed", 72), 1, "the same run, seen again");
  assert.equal(await sync("failed", 71.98), 1, "the same run, its time rounded");
  assert.equal(await sync("running", 48), 1);
  assert.equal(await sync("failed", 48), 2);
  assert.equal(await sync("failed", 24), 3);
  assert.equal(await sync("ok", 1), 0);
  await q(`update ${S}.cos_agents set last_status = 'failed', last_run_at = now() where id = 'trig_countfails1'`);
  await q(`update ${S}.cos_agents set name = 'Renamed', fails = 0 where id = 'trig_countfails1'`);
  assert.equal(await sync("ok", 0), 0);
  await refused(`update ${S}.cos_agents set fails = -1 where id = 'trig_abcdefgh12'`, [], /cos_agents_fails_check/);
});
