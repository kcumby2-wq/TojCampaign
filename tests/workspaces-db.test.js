// Migration 052 in a real Postgres: the workspace tables' rules, and the
// feed functions, which must never return a name or contact details (the
// retreats' athletes are minors). Made-up data only.
//
// Needs a throwaway Postgres: TEST_DATABASE_URL=postgres://… node --test tests/
// Works in its own schema (gfs_workspaces_test) plus a small "stl" schema of
// its own making. Never point it at a real database.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const URL_ = process.env.TEST_DATABASE_URL;
const S = "gfs_workspaces_test";

if (!URL_) {
  test("migration 052 on Postgres (skipped: set TEST_DATABASE_URL to a throwaway Postgres)", { skip: true }, () => {});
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
    if (pattern) assert.match(e.message + " " + (e.constraint || ""), pattern, `expected ${pattern}, got: ${e.message}`);
    return;
  }
  assert.fail(`expected a refusal: ${sql}`);
}

before(async () => {
  pool = await makeSchema(URL_, S, ["047_cos_queue.sql"]);
  await pool.query(file("049_cos_queue_more.sql"));
  // The tables the feeds read, cut down to the columns they use.
  await pool.query(`
    create table ${S}.gfs_events (id uuid primary key default gen_random_uuid(), code text, name text, series text, city text, state text, starts_on date, ends_on date, status text, crew_target int, director_email text);
    create table ${S}.gfs_deliverables (id uuid primary key default gen_random_uuid(), event_id uuid, required int, delivered int, approved_count int);
    create table ${S}.sm_bookings (id uuid primary key default gen_random_uuid(), status text, event_date date, contact_email text);
    drop schema if exists stl cascade;
    create schema stl;
    create table stl.camps (id uuid primary key default gen_random_uuid(), name text, city text, state text, camp_date date, status text, kind text, athlete_cap int);
    create table stl.registrations (id uuid primary key default gen_random_uuid(), camp_id uuid, status text, athlete_first text, athlete_last text, parent_email text, parent_phone text, paid_at timestamptz, checked_in_at timestamptz);
    create table stl.pipeline_posts (id uuid primary key default gen_random_uuid(), title text, published_at timestamptz, active boolean, athletes text[]);
    create table stl.athletes (id uuid primary key default gen_random_uuid(), first_name text, last_name text);
  `);
  for (let i = 0; i < 2; i++) await pool.query(file("052_workspaces.sql")); // safe to run twice
});
after(async () => {
  if (pool) {
    await pool.query("drop schema if exists stl cascade");
    await pool.end();
  }
});

test("the feeds return counts and plain facts, never a name or contact", async () => {
  const [ev] = await q(`insert into gfs_events (code, name, series, city, state, starts_on, status, crew_target, director_email) values ('TPA', 'Tampa Speed Strike', 'Speed Strike', 'Tampa', 'FL', current_date + 20, 'confirmed', 2, 'director@private.test') returning id`);
  await q(`insert into gfs_deliverables (event_id, required, delivered, approved_count) values ($1, 10, 4, 3), ($1, 5, 5, 5)`, [ev.id]);
  await q(`insert into gfs_events (code, starts_on) values ('OLD', current_date - 400)`);
  const [camp] = await q(`insert into stl.camps (name, city, state, camp_date, status, kind, athlete_cap) values ('Little Elm retreat', 'Little Elm', 'TX', current_date + 30, 'open', 'retreat', 300) returning id`);
  await q(`insert into stl.registrations (camp_id, status, athlete_first, athlete_last, parent_email, parent_phone, paid_at) values ($1, 'confirmed', 'Jordan', 'Minor', 'parent@private.test', '555-0100', now()), ($1, 'cancelled', 'Casey', 'Minor', 'p2@private.test', '555-0101', null)`, [camp.id]);
  await q(`insert into stl.athletes (first_name, last_name) values ('Jordan', 'Minor')`);
  await q(`insert into stl.pipeline_posts (title, published_at, active, athletes) values ('Jordan Minor highlight', now(), true, '{Jordan}')`);
  await q(`insert into sm_bookings (status, event_date, contact_email) values ('new', current_date + 10, 'booker@private.test'), ('staffed', current_date + 70, 'b2@private.test')`);

  const [{ p }] = await q(`select ${S}.workspace_feed_pylon() as p`);
  assert.equal(p.length, 1, "the last 30 days and the next 120 only");
  assert.deepEqual([p[0].code, p[0].required, p[0].delivered, p[0].approved], ["TPA", 15, 9, 8]);
  const [{ s }] = await q(`select ${S}.workspace_feed_stl() as s`);
  assert.deepEqual([s.retreats[0].registered, s.retreats[0].paid, s.athletes, s.posts_live], [1, 1, 1, 1]);
  const [{ b }] = await q(`select ${S}.workspace_feed_bookings() as b`);
  assert.deepEqual([b.by_status.new, b.next_60_days], [1, 1]);
  const all = JSON.stringify([p, s, b]);
  for (const secret of ["Jordan", "Casey", "Minor", "private.test", "555-01"]) assert.ok(!all.includes(secret), "leaked: " + secret);
});

test("the workspace tables' rules", async () => {
  await q(`insert into workspaces (slug, name, kind, feeds) values ('pylon', 'Pylon', 'partner', '{pylon_events}')`);
  await refused(`insert into workspaces (slug, name) values ('Bad Slug', 'x')`, [], /workspaces_slug_check/);
  await refused(`insert into workspaces (slug, name, feeds) values ('ok-slug', 'x', '{everything}')`, [], /workspaces_feeds_check/);
  await refused(`insert into workspaces (slug, name, kind) values ('ok-slug', 'x', 'boss')`, [], /workspaces_kind_check/);
  await q(`insert into workspace_members (workspace, email, role) values ('pylon', 'lead@pylon.test', 'lead')`);
  await refused(`insert into workspace_members (workspace, email) values ('pylon', 'Lead@Pylon.test')`, [], /workspace_members_email_check/);
  await refused(`insert into workspace_members (workspace, email) values ('pylon', 'lead@pylon.test')`, [], /workspace_members_workspace_email_key/);
  await refused(`insert into workspace_members (workspace, email) values ('nowhere', 'x@y.test')`, [], /workspace_members_workspace_fkey/);
  await refused(`insert into workspace_members (workspace, email, role) values ('pylon', 'x@y.test', 'owner')`, [], /workspace_members_role_check/);
  await refused(`insert into workspace_invites (workspace, email, token_hash, expires_at) values ('pylon', 'x@y.test', 'short', now())`, [], /workspace_invites_token_hash_check/);
  await q(`insert into cos_queue (ask, title, share_with) values ('ASK-1', 'x', 'pylon')`);
  await refused(`insert into cos_queue (ask, title, share_with) values ('ASK-2', 'x', 'Not A Slug')`, [], /cos_queue_share_with_chk/);
  await q(`insert into cos_shares (ask, workspace) values ('ASK-1', 'pylon')`);
  await refused(`insert into cos_shares (ask, workspace) values ('ASK-1', 'pylon')`, [], /cos_shares_pkey/);
  await refused(`insert into workspace_intakes (workspace, answers) values ('pylon', '[]')`, [], /workspace_intakes_answers_check/);
  await refused(`insert into workspace_kits (workspace, version, kit) values ('pylon', 0, '{}')`, [], /workspace_kits_version_check/);
  await q(`insert into workspace_kits (workspace, version, kit) values ('pylon', 1, '{}')`);
  await refused(`insert into workspace_kits (workspace, version, kit) values ('pylon', 1, '{}')`, [], /workspace_kits_workspace_version_key/);
  await refused(`insert into workspace_runs (workspace, kind) values ('pylon', 'anything')`, [], /workspace_runs_kind_check/);
});

test("service role only, and the feeds run for the server alone", async () => {
  const pol = await q(`select tablename, roles::text from pg_policies where schemaname = $1 and (tablename like 'workspace%' or tablename = 'cos_shares') order by tablename`, [S]);
  assert.deepEqual(pol.map((p) => p.tablename), ["cos_shares", "workspace_intakes", "workspace_invites", "workspace_kits", "workspace_members", "workspace_runs", "workspaces"]);
  assert.ok(pol.every((p) => p.roles === "{service_role}"));
  const fx = await q(`select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('service_role', p.oid, 'execute') as server from pg_proc p where p.pronamespace = $1::regnamespace and p.proname like 'workspace_feed%' order by 1`, [S]);
  assert.deepEqual(fx.map((f) => [f.proname, f.anon, f.server]), [["workspace_feed_bookings", false, true], ["workspace_feed_pylon", false, true], ["workspace_feed_stl", false, true]]);
});
