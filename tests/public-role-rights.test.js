// This app's tables answer to the server only (migration 056). Supabase hands
// anon and authenticated every right on each new table, so a migration that
// makes one has to take them away.
//
// The first test reads the migrations and needs nothing. The rest run 056 on a
// throwaway Postgres: TEST_DATABASE_URL=postgres://… node --test tests/

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const DIR = path.join(__dirname, "..", "db", "migrations");
const read = (f) => fs.readFileSync(path.join(DIR, f), "utf8");
const M056 = read("056_public_role_rights.sql");
const names = (from) => [...M056.slice(M056.indexOf(from)).match(/array\[([^\]]+)\]/)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
const TABLES = names("foreach t in");
const SEQUENCES = names("foreach s in");

test("every table a migration makes takes the public roles' rights away", () => {
  const open = [];
  for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith(".sql"))) {
    const sql = read(f).replace(/--.*$/gm, "");
    for (const [, t] of sql.matchAll(/create table (?:if not exists )?(?:public\.)?(\w+)\s*\(/gi)) {
      const named = new RegExp(`revoke all on (?!function|sequence)[^;]*public\\.${t}\\b`, "i").test(sql);
      const looped = /revoke all on public\.%I from/i.test(sql) && sql.includes(`'${t}'`);
      if (!named && !looped && !TABLES.includes(t)) open.push(`${f}: ${t}`);
    }
  }
  assert.deepEqual(open, [], "add: revoke all on public.<table> from anon, authenticated;");
});

const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) {
  test("migration 056 on Postgres (skipped: set TEST_DATABASE_URL to a throwaway Postgres)", { skip: true }, () => {});
  return;
}

const { makeSchema } = require("./helpers/pg-supabase");
const S = "gfs_public_rights_test";
const sql = M056.replace(/public\./g, `${S}.`);
let pool;
before(async () => {
  pool = await makeSchema(URL_, S, []);
  const all = "anon, authenticated, service_role";
  // As Supabase leaves them: every right, to everyone. One table is missing.
  for (const t of [...TABLES, "bd_models"].filter((x) => x !== "pilots" && x !== "agent_runs"))
    await pool.query(`create table ${S}.${t} (id int); alter table ${S}.${t} enable row level security`);
  for (const s of SEQUENCES) await pool.query(`create sequence ${S}.${s}`);
  await pool.query(`grant usage on schema ${S} to ${all}; grant all on all tables in schema ${S} to ${all}; grant all on all sequences in schema ${S} to ${all}`);
  await pool.query(`create policy waitlist_anon_insert on ${S}.waitlist for insert to anon with check (true)`);
});
after(async () => {
  if (pool) await pool.end();
});

async function as(role, statement) {
  const c = await pool.connect();
  try {
    await c.query(`begin; set local role ${role}`);
    await c.query(statement);
    return "ok";
  } catch (e) {
    return e.message;
  } finally {
    await c.query("rollback");
    c.release();
  }
}

test("056: the public roles keep nothing, the server keeps everything", async () => {
  assert.equal(await as("anon", `insert into ${S}.waitlist values (1)`), "ok", "before: straight past the form");
  await pool.query(sql);
  await pool.query(sql); // safe to run twice

  const left = await pool.query(
    `select grantee, table_name from information_schema.role_table_grants
      where table_schema = $1 and grantee in ('anon', 'authenticated') and table_name <> 'bd_models'`, [S]);
  assert.deepEqual(left.rows, []);
  for (const s of SEQUENCES) {
    const { rows } = await pool.query(`select has_sequence_privilege('anon', $1, 'usage, select, update') as a, has_sequence_privilege('authenticated', $1, 'usage, select, update') as b, has_sequence_privilege('service_role', $1, 'usage') as c`, [`${S}.${s}`]);
    assert.deepEqual(rows[0], { a: false, b: false, c: true }, s);
  }
  assert.match(await as("anon", `insert into ${S}.waitlist values (1)`), /permission denied/);
  assert.match(await as("authenticated", `select * from ${S}.clients`), /permission denied/);
  const { rows: policies } = await pool.query("select policyname from pg_policies where schemaname = $1", [S]);
  assert.deepEqual(policies, []);

  const { rows: kept } = await pool.query(
    `select count(distinct table_name)::int as n from information_schema.role_table_grants where table_schema = $1 and grantee = 'service_role' and privilege_type = 'INSERT'`, [S]);
  assert.equal(kept[0].n, TABLES.length, "each table made here, and bd_models");
});

test("056 leaves the Breakdown app's tables alone", async () => {
  const { rows } = await pool.query(`select has_table_privilege('authenticated', $1, 'select, insert, update, delete') as ok`, [`${S}.bd_models`]);
  assert.equal(rows[0].ok, true);
});
