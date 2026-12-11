// Migration 047 on a real Postgres: what the Action Queue's tables refuse,
// that the API roles are shut out, and the page's writes through
// tests/helpers/pg-supabase.js (two decisions on one item at once included).
//
// Needs a throwaway Postgres: TEST_DATABASE_URL=postgres://… node --test tests/
// Works in its own schema (gfs_action_queue_test), which it DROPS and recreates.
// Never point it at a real database.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) {
  test("migration 047 on Postgres (skipped: set TEST_DATABASE_URL to a throwaway Postgres)", { skip: true }, () => {});
  return;
}

process.env.ADMIN_EMAILS = "kyron@toj.test";
const express = require("express");
const session = require("express-session");
const { setSupabase } = require("../utils/supabase");
const { makeSchema, pgSupabase } = require("./helpers/pg-supabase");
const router = require("../routes/action-queue");

const NAME = "gfs_action_queue_test";
let pool, server, base;
const refused = (p) => p.then(() => false, (e) => /violates|invalid input/.test(e.message));
async function call(method, p, body, cookie) {
  const headers = { "Content-Type": "application/json" };
  if (cookie) headers.Cookie = cookie;
  const r = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => null), cookie: r.headers.get("set-cookie") };
}
const staff = async () => (await call("POST", "/__test/session", {})).cookie.split(";")[0];
const add = async (over = {}) => {
  const cols = { title: "An item", ...over };
  const keys = Object.keys(cols);
  const r = await pool.query(`insert into ${NAME}.action_queue (${keys.join(", ")}) values (${keys.map((_, i) => "$" + (i + 1)).join(", ")}) returning *`, Object.values(cols));
  return r.rows[0];
};

before(async () => {
  pool = await makeSchema(URL_, NAME, ["047_action_queue.sql"]);
  setSupabase(pgSupabase(pool, NAME));
  const app = express();
  app.use(express.json());
  app.use(session({ secret: "test", resave: false, saveUninitialized: false }));
  app.post("/__test/session", (req, res) => { req.session.userEmail = "kyron@toj.test"; req.session.userRole = "admin"; res.json({ ok: true }); });
  app.use("/api/action-queue", router);
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); setSupabase(null); await pool.end(); });

test("items are numbered for their ASK name, and an import can keep its old numbers", async () => {
  const a = await add();
  assert.equal(a.status, "waiting");
  assert.equal(a.mode, "ask");
  assert.equal(a.area, "Company");
  await add({ id: 30, title: "Imported ASK-30" });
  await pool.query(`select setval(pg_get_serial_sequence('${NAME}.action_queue', 'id'), (select max(id) from ${NAME}.action_queue))`);
  assert.equal((await add()).id, 31);
});

test("the table refuses a half decision, a decided waiting item and unknown values", async () => {
  const T = `${NAME}.action_queue`;
  assert.ok(await refused(pool.query(`insert into ${T} (title, status, decided_at) values ('x', 'approved', now())`)), "when without who");
  assert.ok(await refused(pool.query(`insert into ${T} (title, decided_at, decided_by) values ('x', now(), 'k')`)), "waiting but decided");
  assert.ok(await refused(pool.query(`insert into ${T} (title, status) values ('x', 'maybe')`)));
  assert.ok(await refused(pool.query(`insert into ${T} (title, mode) values ('x', 'sometimes')`)));
  assert.ok(await refused(pool.query(`insert into ${T} (title) values ('')`)));
  assert.ok(await refused(pool.query(`insert into ${T} (title, note) values ('x', repeat('n', 2001))`)));
  assert.ok(await refused(pool.query(`insert into ${NAME}.action_briefs (lines) values ('{"a":1}')`)), "lines are a list");
  assert.ok(await refused(pool.query(`insert into ${NAME}.action_settings (key, value) values ('Bad Key', '{}')`)));
  assert.ok(await refused(pool.query(`insert into ${NAME}.action_settings (key, value) values ('autonomy', '[]')`)));
  assert.ok(await refused(pool.query(`insert into ${NAME}.action_log (day, what) values (current_date, '')`)));
});

test("updates stamp updated_at", async () => {
  const a = await add();
  await new Promise((r) => setTimeout(r, 20));
  const b = (await pool.query(`update ${NAME}.action_queue set note = 'n' where id = $1 returning updated_at`, [a.id])).rows[0];
  assert.ok(new Date(b.updated_at) > new Date(a.updated_at));
});

test("row level security is on and the API roles hold no rights", async () => {
  for (const t of ["action_queue", "action_log", "action_briefs", "action_settings"]) {
    const r = await pool.query(`select relrowsecurity from pg_class where oid = '${NAME}.${t}'::regclass`);
    assert.equal(r.rows[0].relrowsecurity, true, t);
    for (const role of ["anon", "authenticated"]) {
      const p = await pool.query(`select has_table_privilege($1, '${NAME}.${t}', 'select') s, has_table_privilege($1, '${NAME}.${t}', 'insert') i`, [role]);
      assert.deepEqual(p.rows[0], { s: false, i: false }, `${role} on ${t}`);
    }
  }
});

test("the page's decision and undo, on the real tables", async () => {
  const a = await add({ title: "Tidy Airtable", undoable: true });
  const c = await staff();
  let r = await call("POST", `/api/action-queue/items/${a.id}/decide`, { status: "approved", note: "ok" }, c);
  assert.equal(r.status, 200);
  const row = (await pool.query(`select * from ${NAME}.action_queue where id = $1`, [a.id])).rows[0];
  assert.equal(row.status, "approved");
  assert.equal(row.decided_by, "kyron@toj.test");
  r = await call("POST", `/api/action-queue/items/${a.id}/decide`, { status: "waiting" }, c);
  assert.equal(r.data.item.status, "waiting");
  assert.equal((await pool.query(`select decided_at from ${NAME}.action_queue where id = $1`, [a.id])).rows[0].decided_at, null);
});

test("two decisions on one item at once: one wins, the other is told it changed", async () => {
  const a = await add({ title: "Raced" });
  const c = await staff();
  const rs = await Promise.all([
    call("POST", `/api/action-queue/items/${a.id}/decide`, { status: "approved" }, c),
    call("POST", `/api/action-queue/items/${a.id}/decide`, { status: "declined" }, c),
  ]);
  const codes = rs.map((r) => r.status).sort();
  assert.deepEqual(codes, [200, 409]);
});

test("settings save as one row, keeping the keys the page doesn't own", async () => {
  await pool.query(`insert into ${NAME}.action_settings (key, value) values ('autonomy', '{"nightShift":"on","ghlSync":"tell"}')`);
  const c = await staff();
  const r = await call("POST", "/api/action-queue/settings", { ghlSync: "off" }, c);
  assert.equal(r.status, 200);
  const v = (await pool.query(`select value from ${NAME}.action_settings where key = 'autonomy'`)).rows[0].value;
  assert.equal(v.ghlSync, "off");
  assert.equal(v.nightShift, "on");
});

test("the page's read on the real tables", async () => {
  await pool.query(`insert into ${NAME}.action_log (day, area, what) values ((now() at time zone 'America/New_York')::date, 'Company', 'Autopilot: nothing new.')`);
  await pool.query(`insert into ${NAME}.action_briefs (run, headline, lines) values ('morning', 'All quiet', '[{"text":"Nothing due","tone":"clear"}]')`);
  const r = await call("GET", "/api/action-queue", undefined, await staff());
  assert.equal(r.status, 200);
  assert.equal(r.data.brief.headline, "All quiet");
  assert.equal(r.data.brief.lines[0].text, "Nothing due");
  assert.ok(r.data.log.some((e) => e.what === "Autopilot: nothing new."));
  assert.ok(r.data.items.length >= 3);
});

test("the import's SQL runs on the real tables, twice without harm", async () => {
  const { toSql } = require("../scripts/import-action-queue");
  const exp = {
    queue: [{ id: "ask-41", data: { ask: "ASK-41", title: "Imported with 'quotes'", status: "held", note: "Parked", created: "2026-11-23T20:30:00Z" } }],
    log: [{ id: "2026-12-11", data: { date: "2026-12-11", entries: [{ area: "Company", at: "2026-12-11T15:00:00Z", what: "Autopilot: nothing new." }] } }],
    brief: { run: "friday", at: "2026-12-11T19:58:00Z", headline: "Imported brief", lines: [{ area: "Company", text: "One line", tone: "info" }] },
    settings: { ghlSync: "tell", nightShift: "on" },
  };
  const sql = toSql(exp, new Date("2026-12-11T20:00:00Z")).sql.replace(/public\./g, `${NAME}.`);
  await pool.query(`delete from ${NAME}.action_settings`);
  await pool.query(sql);
  await pool.query(sql);
  const items = (await pool.query(`select * from ${NAME}.action_queue where id = 41`)).rows;
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "Imported with 'quotes'");
  assert.equal(items[0].status, "held");
  assert.ok((await add()).id > 41, "new items number after the imported ones");
  assert.equal((await pool.query(`select value from ${NAME}.action_settings where key = 'autonomy'`)).rows[0].value.nightShift, "on");
  assert.equal((await pool.query(`select count(*)::int n from ${NAME}.action_briefs where headline = 'Imported brief'`)).rows[0].n, 1);
  assert.equal((await pool.query(`select count(*)::int n from ${NAME}.action_log where what = 'Autopilot: nothing new.' and created_by = 'artifact import'`)).rows[0].n, 1);
});
