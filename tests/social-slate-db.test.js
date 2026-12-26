// Migration 061 in a real Postgres: nothing is scheduled or posted without
// Kyron's yes, a consent mark says who made it, and a slip can't outlive two
// hours. Made-up data only.
//
// Needs a throwaway Postgres: TEST_DATABASE_URL=postgres://… node --test tests/
// Works in its own schema (gfs_social_slate_test). Never point it at a real database.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const URL_ = process.env.TEST_DATABASE_URL;
const S = "gfs_social_slate_test";

if (!URL_) {
  test("migration 061 on Postgres (skipped: set TEST_DATABASE_URL to a throwaway Postgres)", { skip: true }, () => {});
  return;
}

const { makeSchema } = require("./helpers/pg-supabase");
let pool;
const q = async (sql, params) => (await pool.query(sql, params)).rows;
const file = (f) => fs.readFileSync(path.join(__dirname, "..", "db", "migrations", f), "utf8").replace(/public\./g, `${S}.`);
async function refused(sql, params, pattern) {
  try {
    await q(sql, params);
  } catch (e) {
    assert.match(e.message + " " + (e.constraint || ""), pattern, `expected ${pattern}, got: ${e.message}`);
    return;
  }
  assert.fail(`expected a refusal: ${sql}`);
}

before(async () => {
  pool = await makeSchema(URL_, S, ["051_cos_agents.sql", "061_studio_slate.sql", "062_studio_picks.sql"]);
  for (const f of ["061_studio_slate.sql", "062_studio_picks.sql"]) await pool.query(file(f)); // safe to run twice
});
after(async () => {
  if (pool) await pool.end();
});
const add = (id, extra = {}) => { const row = { id, day: "2030-01-02", lane: "TOJ", title: "Three rules", ...extra }, c = Object.keys(row); return q(`insert into slate_pieces (${c.join(", ")}) values (${c.map((_, i) => "$" + (i + 1)).join(", ")})`, Object.values(row)); };

test("nothing goes out without Kyron's yes", async () => {
  await add("p-1");
  for (const s of ["approved", "scheduled", "pull_requested", "pulled", "failed", "posted"]) await refused(`update slate_pieces set status = $1 where id = 'p-1'`, [s], /slate_pieces_kyron_yes/);
  for (const s of ["changes", "rejected"]) await refused(`update slate_pieces set status = $1 where id = 'p-1'`, [s], /slate_pieces_answered/);
  await q(`update slate_pieces set status = 'approved', yes_at = now(), answered_at = now() where id = 'p-1'`);
  await refused(`update slate_pieces set yes_at = null where id = 'p-1'`, [], /slate_pieces_kyron_yes/);
});
test("a piece has a plain id, a real lane and a sane size", async () => {
  await refused(`insert into slate_pieces (id, day, lane, title) values ('../x', now(), 'TOJ', 'x')`, [], /slate_pieces_id/);
  await refused(`insert into slate_pieces (id, day, lane, title) values ('p-2', now(), 'Other', 'x')`, [], /slate_pieces_lane/);
  await refused(`insert into slate_pieces (id, day, lane, title, media) values ('p-2', now(), 'TOJ', 'x', '{}')`, [], /slate_pieces_media/);
  await refused(`insert into slate_pieces (id, day, lane, title, caption) values ('p-2', now(), 'TOJ', 'x', repeat('x', 2201))`, [], /slate_pieces_caption/);
  await add("p-3", { replaces: "p-1" });
  await refused(`insert into slate_pieces (id, day, lane, title, replaces) values ('p-4', now(), 'TOJ', 'x', 'nope')`, [], /slate_pieces_replaces/);
});
test("a creative read is 0 to 100 with a short reason, and changes no answer", async () => {
  await add("p-5", { taste: 0, taste_why: "x".repeat(200) });
  for (const t of [-1, 101]) await refused(`update slate_pieces set taste = $1 where id = 'p-5'`, [t], /slate_pieces_taste_check/);
  await refused(`update slate_pieces set taste_why = repeat('x', 201) where id = 'p-5'`, [], /slate_pieces_taste_why_check/);
  assert.deepEqual((await q(`select status, yes_at from slate_pieces where id = 'p-5'`))[0], { status: "review", yes_at: null });
});
test("a consent mark says who made it", async () => {
  await q(`insert into slate_clips (id, name) values ('a', 'C1.MP4')`);
  assert.equal((await q(`select consent from slate_clips`))[0].consent, "unknown");
  await refused(`update slate_clips set consent = 'cleared' where id = 'a'`, [], /slate_clips_marked/);
  await q(`update slate_clips set consent = 'cleared', marked_by = 'Kyron' where id = 'a'`);
});
test("a slip is a hash and lasts two hours at most", async () => {
  await q(`insert into slate_slips (token_hash, made_for) values (repeat('a', 64), 'test')`);
  const r = (await q(`select extract(epoch from expires_at - created_at)::int as s from slate_slips`))[0];
  assert.equal(r.s, 3600);
  await refused(`insert into slate_slips (token_hash, made_for) values ('plain words', 'test')`, [], /slate_slips_token_hash/);
  await refused(`insert into slate_slips (token_hash, made_for, expires_at) values (repeat('b', 64), 'test', now() + interval '1 day')`, [], /slate_slips_short/);
});
test("the public keys can't read or write any of it", async () => {
  for (const t of ["slate_pieces", "slate_settings", "slate_clips", "slate_slips"]) {
    const r = (await q(`select c.relrowsecurity as rls, has_table_privilege('anon', c.oid, 'select') as a, has_table_privilege('authenticated', c.oid, 'insert') as b from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relname = $2`, [S, t]))[0];
    assert.deepEqual(r, { rls: true, a: false, b: false }, t);
  }
});
