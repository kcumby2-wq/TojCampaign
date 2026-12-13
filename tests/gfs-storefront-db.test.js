// Migration 052 in a real Postgres: a stop's storefront link saves (ASK-19).
// 024's check used a repeat count over Postgres's limit of 255, so any
// non-empty value errored.
//
// Needs a throwaway Postgres: TEST_DATABASE_URL=postgres://… node --test tests/
// Works in its own schema (gfs_storefront_test), which it DROPS and recreates.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { makeSchema } = require("./helpers/pg-supabase");

const URL_ = process.env.TEST_DATABASE_URL;
const S = "gfs_storefront_test";

if (!URL_) {
  test("gfs storefront link (skipped: set TEST_DATABASE_URL to a throwaway Postgres)", { skip: true }, () => {});
  return;
}

let pool;
let id;
const D = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const save = (url) => pool.query("update gfs_events set storefront_url = $1 where id = $2", [url, id]);

before(async () => {
  pool = await makeSchema(URL_, S);
  const r = await pool.query(
    `insert into gfs_events (code, name, series, size, region, city, state, tz, starts_on, ends_on, ends_at, created_by)
     values ('Tampa2027', 'Legacy Tour · Tampa', 'Legacy Tour', 'premier', 'southeast', 'Tampa', 'FL', 'America/New_York', $1, $2, now(), 'kyron@example.com') returning id`,
    [D(20), D(21)]
  );
  id = r.rows[0].id;
});
after(async () => {
  if (pool) await pool.end();
});

test("a storefront link saves, and can be cleared", async () => {
  await save("https://www.sportsclippers.com/creators/Kyron");
  const r = await pool.query("select storefront_url from gfs_events where id = $1", [id]);
  assert.equal(r.rows[0].storefront_url, "https://www.sportsclippers.com/creators/Kyron");
  await save(null);
});

test("the same rule as before: https only, no spaces, at most 300 characters after https://", async () => {
  for (const bad of ["http://example.com/x", "https://a b.com", "https://abc", "https://" + "a".repeat(301)]) {
    await assert.rejects(save(bad), /gfs_events_storefront_url_check/, bad);
  }
  await save("https://" + "a".repeat(300));
  await save("https://abcd");
});

test("052 is safe to run twice", async () => {
  const fs = require("fs");
  const path = require("path");
  const sql = fs.readFileSync(path.join(__dirname, "..", "db", "migrations", "052_gfs_storefront_url_check.sql"), "utf8").replace(/public\./g, `${S}.`);
  await pool.query(sql);
  await save("https://www.sportsclippers.com/creators/Kyron");
});
