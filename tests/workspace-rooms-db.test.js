// Migrations 053, 054 and 055 in a real Postgres: the plan board, requests and the room's
// history keep their rules, nothing in them can point at another room's row
// by accident, and the agents switch starts off. Made-up data only.
//
// Needs a throwaway Postgres: TEST_DATABASE_URL=postgres://… node --test tests/
// Works in its own schema (gfs_rooms_test). Never point it at a real database.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const URL_ = process.env.TEST_DATABASE_URL;
const S = "gfs_rooms_test";

if (!URL_) {
  test("migration 053 on Postgres (skipped: set TEST_DATABASE_URL to a throwaway Postgres)", { skip: true }, () => {});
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
  await pool.query(file("052_workspaces.sql"));
  await q(`insert into workspaces (slug, name, kind) values ('partner', 'Partner Co', 'partner')`);
  for (let i = 0; i < 2; i++) await pool.query(file("053_workspace_rooms.sql")); // safe to run twice
  for (let i = 0; i < 2; i++) await pool.query(file("054_workspace_theme.sql"));
  for (let i = 0; i < 2; i++) await pool.query(file("055_workspace_reach.sql"));
});
after(async () => {
  if (pool) await pool.end();
});

test("the agents switch starts off, for rooms made before 053 and after", async () => {
  await q(`insert into workspaces (slug, name) values ('later', 'Later')`);
  const rows = await q(`select slug, agents_on from workspaces order by slug`);
  assert.deepEqual(rows.map((r) => [r.slug, r.agents_on]), [["later", false], ["partner", false]]);
  await refused(`update workspaces set agents_note = repeat('x', 301) where slug = 'partner'`, [], /workspaces_agents_note_chk/);
});

test("tasks: sides, statuses and dates are checked, and a kit line becomes one task", async () => {
  await q(`insert into workspace_tasks (workspace, title, due) values ('partner', 'Send the roster', '2026-12-20')`);
  await refused(`insert into workspace_tasks (workspace, title) values ('partner', '')`, [], /workspace_tasks_title_check/);
  await refused(`insert into workspace_tasks (workspace, title, side) values ('partner', 'x', 'them')`, [], /workspace_tasks_side_check/);
  await refused(`insert into workspace_tasks (workspace, title, status) values ('partner', 'x', 'deleted')`, [], /workspace_tasks_status_check/);
  await refused(`insert into workspace_tasks (workspace, title) values ('nowhere', 'x')`, [], /workspace_tasks_workspace_fkey/);
  await refused(`insert into workspace_tasks (workspace, title, source) values ('partner', 'x', 'kit')`, [], /workspace_tasks_check/);
  const [k] = await q(`insert into workspace_kits (workspace, version, kit) values ('partner', 1, '{}') returning id`);
  await q(`insert into workspace_tasks (workspace, title, source, kit_id, kit_ref) values ('partner', 'Confirm crew', 'kit', $1, 'checklist:0')`, [k.id]);
  await refused(`insert into workspace_tasks (workspace, title, source, kit_id, kit_ref) values ('partner', 'Again', 'kit', $1, 'checklist:0')`, [k.id], /workspace_tasks_kit_ref_uq/);
  await refused(`insert into workspace_tasks (workspace, title, kit_id, kit_ref) values ('partner', 'x', $1, 'checklist:1')`, [k.id], /workspace_tasks_check/);
});

test("requests and the room's history keep their rules", async () => {
  const [r] = await q(`insert into workspace_requests (workspace, title) values ('partner', 'Need the logo') returning id, status`);
  assert.equal(r.status, "open");
  await refused(`insert into workspace_requests (workspace, title, status) values ('partner', 'x', 'pending')`, [], /workspace_requests_status_check/);
  await refused(`insert into workspace_requests (workspace, title, detail) values ('partner', 'x', repeat('y', 1501))`, [], /workspace_requests_detail_check/);
  const [t] = await q(`insert into workspace_tasks (workspace, title) values ('partner', 'A task') returning id`);
  await q(`insert into workspace_updates (workspace, kind, body, request_id) values ('partner', 'comment', 'Sent', $1)`, [r.id]);
  await q(`insert into workspace_updates (workspace, kind, body) values ('partner', 'note', 'Heads up')`);
  await refused(`insert into workspace_updates (workspace, kind, body) values ('partner', 'comment', 'On nothing')`, [], /workspace_updates_check/);
  await refused(`insert into workspace_updates (workspace, kind, body, task_id, request_id) values ('partner', 'comment', 'Both', $1, $2)`, [t.id, r.id], /workspace_updates_check/);
  await refused(`insert into workspace_updates (workspace, kind, body) values ('partner', 'shout', 'x')`, [], /workspace_updates_kind_check/);
  await refused(`insert into workspace_updates (workspace, kind, body) values ('partner', 'note', '')`, [], /workspace_updates_body_check/);
});

test("the new tables are for the server alone", async () => {
  const pol = await q(`select tablename, roles::text from pg_policies where schemaname = $1 and tablename in ('workspace_tasks', 'workspace_requests', 'workspace_updates') order by tablename`, [S]);
  assert.deepEqual(pol.map((p) => [p.tablename, p.roles]), [["workspace_requests", "{service_role}"], ["workspace_tasks", "{service_role}"], ["workspace_updates", "{service_role}"]]);
  const rls = await q(`select relname, relrowsecurity from pg_class where relnamespace = $1::regnamespace and relname in ('workspace_tasks', 'workspace_requests', 'workspace_updates') order by relname`, [S]);
  assert.ok(rls.length === 3 && rls.every((r) => r.relrowsecurity));
});

test("each room's look starts empty and stays a small object (054)", async () => {
  const rows = await q(`select slug, theme from workspaces order by slug`);
  assert.ok(rows.length && rows.every((r) => JSON.stringify(r.theme) === "{}"));
  await q(`update workspaces set theme = '{"brand":"toj","accent":"#c89848"}' where slug = 'partner'`);
  await refused(`update workspaces set theme = '[]' where slug = 'partner'`, [], /workspaces_theme_chk/);
  await refused(`update workspaces set theme = jsonb_build_object('headline', repeat('x', 3000)) where slug = 'partner'`, [], /workspaces_theme_chk/);
});

test("emails start off for every room and weekly for every person (055)", async () => {
  const rooms = await q(`select emails_on from workspaces`);
  assert.ok(rooms.length && rooms.every((r) => r.emails_on === false));
  await q(`insert into workspace_members (workspace, email, role) values ('partner', 'someone@partner.test', 'member') on conflict do nothing`);
  const [m] = await q(`select emails, last_digest_at from workspace_members where email = 'someone@partner.test'`);
  assert.deepEqual([m.emails, m.last_digest_at], ["weekly", null]);
  await refused(`update workspace_members set emails = 'daily' where email = 'someone@partner.test'`, [], /workspace_members_emails_chk/);
  const [r] = await q(`insert into workspace_requests (workspace, title) values ('partner', 'Mail test') returning answer_mailed_at`);
  assert.equal(r.answer_mailed_at, null);
});

test("sign-in links keep a hash, run an hour at most, and are lower-case (055)", async () => {
  const h = "a".repeat(64);
  await q(`insert into workspace_signin_links (email, token_hash, expires_at) values ('lead@partner.test', $1, now() + interval '15 minutes')`, [h]);
  await refused(`insert into workspace_signin_links (email, token_hash, expires_at) values ('lead@partner.test', $1, now() + interval '15 minutes')`, [h], /workspace_signin_links_token_hash_key/);
  await refused(`insert into workspace_signin_links (email, token_hash, expires_at) values ('Lead@partner.test', $1, now() + interval '15 minutes')`, ["b".repeat(64)], /workspace_signin_links_email_check/);
  await refused(`insert into workspace_signin_links (email, token_hash, expires_at) values ('lead@partner.test', 'short', now() + interval '15 minutes')`, [], /workspace_signin_links_token_hash_check/);
  await refused(`insert into workspace_signin_links (email, token_hash, expires_at) values ('lead@partner.test', $1, now() + interval '2 hours')`, ["c".repeat(64)], /workspace_signin_links_check/);
});

test("the campaign's numbers: a short label, a sensible value, history kept (055)", async () => {
  await q(`insert into workspace_numbers (workspace, label, value, goal) values ('partner', 'Registrations', 21, 72), ('partner', 'Registrations', 38, 72)`);
  await q(`insert into workspace_numbers (workspace, label, retired) values ('partner', 'Registrations', true)`);
  assert.equal((await q(`select count(*)::int as n from workspace_numbers where workspace = 'partner'`))[0].n, 3);
  await refused(`insert into workspace_numbers (workspace, label, value) values ('partner', '', 1)`, [], /workspace_numbers_label_check/);
  await refused(`insert into workspace_numbers (workspace, label, value) values ('partner', 'x', -1)`, [], /workspace_numbers_value_check/);
  await refused(`insert into workspace_numbers (workspace, label, value, goal) values ('partner', 'x', 1, 0)`, [], /workspace_numbers_goal_check/);
  await refused(`insert into workspace_numbers (workspace, label) values ('partner', 'x')`, [], /workspace_numbers_check/);
  await refused(`insert into workspace_numbers (workspace, label, value) values ('nowhere', 'x', 1)`, [], /workspace_numbers_workspace_fkey/);
  const pol = await q(`select tablename, roles::text from pg_policies where schemaname = $1 and tablename in ('workspace_signin_links', 'workspace_numbers') order by tablename`, [S]);
  assert.deepEqual(pol.map((p) => [p.tablename, p.roles]), [["workspace_numbers", "{service_role}"], ["workspace_signin_links", "{service_role}"]]);
});
