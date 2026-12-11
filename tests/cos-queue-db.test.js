// Migration 047 in a real Postgres: the Action Queue copy and Kyron's taps,
// with the routes running against it, so the routes and the database's own
// checks run together. Made-up items only.
//
// Needs a throwaway Postgres: TEST_DATABASE_URL=postgres://… node --test tests/
// Works in its own schema (gfs_cos_queue_test), which it DROPS and recreates.
// Never point it at a real database.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const express = require("express");
const session = require("express-session");

const URL_ = process.env.TEST_DATABASE_URL;
const S = "gfs_cos_queue_test";

if (!URL_) {
  test("migration 047 on Postgres (skipped: set TEST_DATABASE_URL to a throwaway Postgres)", { skip: true }, () => {});
  return;
}

process.env.ADMIN_EMAILS = "kyron@example.com";
const { makeSchema, pgSupabase } = require("./helpers/pg-supabase");
const { setSupabase } = require("../utils/supabase");

let pool, server, base;
const q = async (sql, params) => (await pool.query(sql, params)).rows;
const apply = async () => pool.query(fs.readFileSync(path.join(__dirname, "..", "db", "migrations", "047_cos_queue.sql"), "utf8").replace(/public\./g, `${S}.`));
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
  pool = await makeSchema(URL_, S, ["047_cos_queue.sql"]);
  await apply(); // safe to run twice
  setSupabase(pgSupabase(pool, S));
  const app = express();
  app.use(express.json());
  app.use(session({ secret: "cos-db-test", resave: false, saveUninitialized: false }));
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

test("the copy: one row per item, its words and sorts checked, nothing private in a link", async () => {
  await q(`insert into cos_queue (ask, title, area, sort, rank, status, chat_yes, due, source_url, synced_by)
           values ('ASK-25', 'Tampa stop: 0 of 2 crew', 'Pylon / GFS', 'fire', 1, 'waiting', false, '2026-12-19', 'https://app.notion.com/p/abc', 'night')`);
  await refused(`insert into cos_queue (ask, title) values ('ASK-25', 'again')`, [], /duplicate key|cos_queue_pkey/);
  await refused(`insert into cos_queue (ask, title) values ('ask-26', 'x')`, [], /cos_queue_ask_check/);
  await refused(`insert into cos_queue (ask, title) values ('ASK-26', '')`, [], /cos_queue_title_check/);
  await refused(`insert into cos_queue (ask, title, area) values ('ASK-26', 'x', 'TXHS Outlet')`, [], /cos_queue_area_check/);
  await refused(`insert into cos_queue (ask, title, sort) values ('ASK-26', 'x', 'urgent')`, [], /cos_queue_sort_check/);
  await refused(`insert into cos_queue (ask, title, status) values ('ASK-26', 'x', 'deleted')`, [], /cos_queue_status_check/);
  await refused(`insert into cos_queue (ask, title, source_url) values ('ASK-26', 'x', 'https://user:pw@example.com/a')`, [], /cos_queue_source_url_check/);
  await refused(`insert into cos_queue (ask, title, source_url) values ('ASK-26', 'x', 'javascript:alert(1)')`, [], /cos_queue_source_url_check/);
  await refused(`insert into cos_queue (ask, title, synced_by) values ('ASK-26', 'x', 'someone')`, [], /cos_queue_synced_by_check/);
  await refused(`insert into cos_queue (ask, title, detail) values ('ASK-26', 'x', repeat('a', 801))`, [], /cos_queue_detail_check/);
  // The agents' upsert: a changed item updates in place.
  await q(`insert into cos_queue (ask, title, area, sort, status, synced_by) values ('ASK-25', 'Tampa stop: 1 of 2 crew', 'Pylon / GFS', 'fire', 'waiting', 'morning')
           on conflict (ask) do update set title = excluded.title, synced_by = excluded.synced_by, synced_at = now()`);
  assert.equal((await q(`select title, synced_by from cos_queue where ask = 'ASK-25'`))[0].title, "Tampa stop: 1 of 2 crew");
});

test("taps: one open tap per item; change needs words; only a park has a date; taken or withdrawn, not both", async () => {
  await q(`insert into cos_queue (ask, title) values ('ASK-1', 'A decision')`);
  await q(`insert into cos_decisions (ask, decision, decided_by) values ('ASK-1', 'yes', 'kyron@example.com')`);
  await refused(`insert into cos_decisions (ask, decision, decided_by) values ('ASK-1', 'no', 'kyron@example.com')`, [], /cos_decisions_one_open_idx/);
  await refused(`insert into cos_decisions (ask, decision, decided_by) values ('ASK-2', 'merge', 'kyron@example.com')`, [], /cos_decisions_decision_check/);
  await refused(`insert into cos_decisions (ask, decision, decided_by) values ('ASK-2', 'change', 'kyron@example.com')`, [], /cos_decisions_change_note_chk/);
  await refused(`insert into cos_decisions (ask, decision, note, decided_by) values ('ASK-2', 'change', '   ', 'kyron@example.com')`, [], /cos_decisions_change_note_chk/);
  await refused(`insert into cos_decisions (ask, decision, until, decided_by) values ('ASK-2', 'yes', '2026-12-20', 'kyron@example.com')`, [], /cos_decisions_park_until_chk/);
  await refused(`insert into cos_decisions (ask, decision, decided_by, taken_at, withdrawn_at) values ('ASK-2', 'yes', 'kyron@example.com', now(), now())`, [], /cos_decisions_taken_or_withdrawn_chk/);
  await refused(`insert into cos_decisions (ask, decision, decided_by, taken_by) values ('ASK-2', 'yes', 'kyron@example.com', 'someone')`, [], /cos_decisions_taken_by_check/);
  // Once taken, a new tap on the same item is fine.
  await q(`update cos_decisions set taken_at = now(), taken_by = 'night', taken_result = 'Approved in the Action Queue' where ask = 'ASK-1'`);
  await q(`insert into cos_decisions (ask, decision, decided_by) values ('ASK-1', 'no', 'kyron@example.com')`);
});

test("service role only: the API roles get nothing", async () => {
  const pol = await q(`select tablename, roles::text from pg_policies where schemaname = $1 order by tablename`, [S]);
  assert.deepEqual(pol.map((p) => [p.tablename, p.roles]), [["cos_decisions", "{service_role}"], ["cos_queue", "{service_role}"]]);
  const rls = await q(`select relname, relrowsecurity from pg_class where relnamespace = $1::regnamespace and relname in ('cos_queue', 'cos_decisions') order by relname`, [S]);
  assert.ok(rls.every((r) => r.relrowsecurity));
});

test("the routes against the real tables: list, tap, replace, withdraw", async () => {
  let cookie = "";
  const call = async (p, { method = "GET", body } = {}) => {
    const r = await fetch(base + p, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get("set-cookie");
    if (sc) cookie = sc.split(";")[0];
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  await call("/test-login", { method: "POST", body: { email: "kyron@example.com", role: "staff" } });
  await q(`insert into cos_queue (ask, title, sort, status, chat_yes) values ('ASK-15', 'Merge PR #52?', 'batch', 'waiting', true), ('ASK-13', 'Closed', 'decision', 'done', false)`);
  const list = await call("/api/cos-queue");
  assert.equal(list.status, 200);
  assert.equal(list.json.set_up, true);
  assert.deepEqual(list.json.groups.batch.map((x) => x.ask), ["ASK-15"]);
  assert.ok(!JSON.stringify(list.json).includes("ASK-13"));
  const yes = await call("/api/cos-queue/ASK-15/decision", { method: "POST", body: { decision: "yes" } });
  assert.equal(yes.status, 201);
  assert.equal(yes.json.needs_chat_yes, true);
  const park = await call("/api/cos-queue/ASK-15/decision", { method: "POST", body: { decision: "park" } });
  assert.equal(park.status, 201);
  const rows = await q(`select decision, until from cos_decisions where ask = 'ASK-15'`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].decision, "park");
  assert.ok(rows[0].until);
  assert.equal((await call("/api/cos-queue/ASK-15/withdraw", { method: "POST", body: {} })).status, 200);
  assert.equal((await call("/api/cos-queue/ASK-13/decision", { method: "POST", body: { decision: "yes" } })).status, 409);
});
