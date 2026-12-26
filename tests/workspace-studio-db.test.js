// Migration 059 in a real Postgres: the Studio starts off, a video can't be
// posted without both yeses, a shoot can't be cut before consent is checked,
// and a note can't reach another room's video. Made-up data only.
//
// Needs a throwaway Postgres: TEST_DATABASE_URL=postgres://… node --test tests/
// Works in its own schema (gfs_room_studio_test). Never point it at a real database.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const URL_ = process.env.TEST_DATABASE_URL;
const S = "gfs_room_studio_test";

if (!URL_) {
  test("migration 059 on Postgres (skipped: set TEST_DATABASE_URL to a throwaway Postgres)", { skip: true }, () => {});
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
  pool = await makeSchema(URL_, S, ["047_cos_queue.sql"]);
  for (const f of ["049_cos_queue_more.sql", "052_workspaces.sql", "053_workspace_rooms.sql", "054_workspace_theme.sql", "055_workspace_reach.sql"]) await pool.query(file(f));
  await q(`insert into workspaces (slug, name) values ('partner', 'Partner Co'), ('other', 'Other Camp')`);
  for (let i = 0; i < 2; i++) await pool.query(file("059_workspace_studio.sql")); // safe to run twice
  for (let i = 0; i < 2; i++) await pool.query(file("060_review_timeline.sql"));
});
after(async () => {
  if (pool) await pool.end();
});

const video = async (extra = {}) => {
  const row = { workspace: "partner", title: "Quiet feet", object_key: "k" + Math.random(), consent_ok: true, ...extra };
  const cols = Object.keys(row);
  return (await q(`insert into workspace_reviews (${cols.join(", ")}) values (${cols.map((_, i) => "$" + (i + 1)).join(", ")}) returning *`, Object.values(row)))[0];
};

test("the Studio starts off, for rooms made before 059 and after", async () => {
  await q(`insert into workspaces (slug, name) values ('later', 'Later')`);
  assert.deepEqual((await q(`select studio_on from workspaces`)).map((r) => r.studio_on), [false, false, false]);
});

test("a video needs consent and its file", async () => {
  await refused(`insert into workspace_reviews (workspace, title, object_key, consent_ok) values ('partner', 'x', 'k1', false)`, [], /consent_ok/);
  await refused(`insert into workspace_reviews (workspace, title, object_key) values ('partner', 'x', 'k1')`, [], /consent_ok/);
  await refused(`insert into workspace_reviews (workspace, title, consent_ok) values ('partner', 'x', true)`, [], /workspace_reviews_file/);
  await refused(`insert into workspace_reviews (workspace, title, object_key, consent_ok) values ('nowhere', 'x', 'k1', true)`, [], /workspace_reviews_workspace_fkey/);
});

test("nothing is cleared without the room's yes, or posted without Kyron's", async () => {
  const v = await video();
  for (const s of ["approved", "cleared", "posted"]) await refused(`update workspace_reviews set status = $2 where id = $1`, [v.id, s], /two_yeses|kyron_yes/);
  await q(`update workspace_reviews set status = 'approved', room_yes_at = now() where id = $1`, [v.id]);
  await refused(`update workspace_reviews set status = 'posted', posted_at = now() where id = $1`, [v.id], /kyron_yes/);
  await q(`update workspace_reviews set status = 'cleared', cleared_at = now() where id = $1`, [v.id]);
  await refused(`update workspace_reviews set room_yes_at = null where id = $1`, [v.id], /two_yeses/);
  await q(`update workspace_reviews set status = 'posted', posted_at = now() where id = $1`, [v.id]);
});

test("taken down means the file is gone, and a video has one newer version", async () => {
  const v = await video();
  await refused(`update workspace_reviews set status = 'removed' where id = $1`, [v.id], /workspace_reviews_file/);
  await video({ replaces: v.id, version: 2 });
  await assert.rejects(video({ replaces: v.id, version: 2 }), /workspace_reviews_replaces_uq/);
  await q(`update workspace_reviews set status = 'removed', object_key = null where id = $1`, [v.id]);
});

test("a shoot isn't cut before consent is checked, and its counts add up", async () => {
  const [s] = await q(`insert into workspace_shoots (workspace, name, source_url, releases, minors) values ('partner', 'Session 11', 'https://www.dropbox.com/x', 'not_sure', 'yes') returning *`);
  assert.deepEqual([s.status, s.consent], ["sent", "not_checked"]);
  for (const to of ["cutting", "delivered"]) await refused(`update workspace_shoots set status = $2 where id = $1`, [s.id, to], /consent_first/);
  await refused(`update workspace_shoots set clips = 5, labeled = 6 where id = $1`, [s.id], /workspace_shoots_counts/);
  await q(`update workspace_shoots set consent = 'some_held', status = 'cutting', clips = 5, held = 1 where id = $1`, [s.id]);
  await refused(`update workspace_shoots set consent = 'not_checked' where id = $1`, [s.id], /consent_first/);
  await refused(`insert into workspace_shoots (workspace, name, source_url, releases, minors) values ('partner', 'x', 'http://x', 'not_sure', 'no')`, [], /source_url/);
  await refused(`insert into workspace_shoots (workspace, name, source_url, minors) values ('partner', 'x', 'https://x', 'no')`, [], /releases/);
});

test("060: Kyron's yes can sit on a video the room hasn't answered, and clears nothing alone; a timeline is a small object", async () => {
  const v = await video();
  await q(`update workspace_reviews set cleared_at = now(), cleared_by = 'k@toj.test' where id = $1`, [v.id]);
  await refused(`update workspace_reviews set status = 'cleared' where id = $1`, [v.id], /two_yeses/);
  await refused(`update workspace_reviews set status = 'posted' where id = $1`, [v.id], /two_yeses/);
  await q(`update workspace_reviews set status = 'cleared', room_yes_at = now() where id = $1`, [v.id]);
  await q(`update workspace_reviews set timeline = '{"seconds": 9, "wave": [1, 2]}' where id = $1`, [v.id]);
  await refused(`update workspace_reviews set timeline = '[1]' where id = $1`, [v.id], /timeline_shape/);
  await refused(`update workspace_reviews set timeline = jsonb_build_object('x', repeat('y', 60001)) where id = $1`, [v.id], /timeline_shape/);
});

test("a note is about one thing in its own room", async () => {
  const v = await video();
  const [b] = await q(`insert into workspace_board_items (workspace, board, kind, title) values ('partner', 'Retreat', 'shot', 'Wide') returning id`);
  const note = (cols, vals) => [`insert into workspace_studio_notes (workspace, kind, ${cols}) values ${vals}`];
  await q(note("review_id, body, at_second", `('partner', 'note', '${v.id}', 'Hold this', 4)`)[0]);
  await q(note("review_id, answer", `('partner', 'answer', '${v.id}', 'approve')`)[0]);
  await refused(note("review_id, body", `('other', 'note', '${v.id}', 'hi')`)[0], [], /review_fk/);
  await refused(note("board_id, body", `('other', 'note', '${b.id}', 'hi')`)[0], [], /board_fk/);
  await refused(note("body", `('partner', 'note', 'hi')`)[0], [], /one_thing/);
  await refused(note("review_id, board_id, body", `('partner', 'note', '${v.id}', '${b.id}', 'hi')`)[0], [], /one_thing/);
  await refused(note("board_id, body, at_second", `('partner', 'note', '${b.id}', 'hi', 3)`)[0], [], /video_only/);
  await refused(note("review_id", `('partner', 'note', '${v.id}')`)[0], [], /words/);
  await refused(note("review_id, body, answer", `('partner', 'note', '${v.id}', 'x', 'approve')`)[0], [], /notes_answer/);
});

test("renaming a room carries its Studio along", async () => {
  await q(`insert into workspace_lessons (workspace, lesson, email, body) values ('partner', 'write-your-standard', 'lead@partner.test', 'Feet first')`);
  await q(`update workspaces set slug = 'renamed' where slug = 'partner'`);
  for (const t of ["workspace_reviews", "workspace_shoots", "workspace_board_items", "workspace_studio_notes", "workspace_lessons"]) {
    const [r] = await q(`select count(*) filter (where workspace = 'renamed')::int moved, count(*) filter (where workspace = 'partner')::int stayed from ${t}`);
    assert.ok(r.moved > 0 && r.stayed === 0, t);
  }
});

test("only the server reads any of it", async () => {
  const rows = await q(`select c.relname, c.relrowsecurity rls, has_table_privilege('anon', c.oid, 'select') anon, has_table_privilege('authenticated', c.oid, 'insert') auth
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relname in ('workspace_reviews', 'workspace_shoots', 'workspace_board_items', 'workspace_studio_notes', 'workspace_lessons')`, [S]);
  assert.equal(rows.length, 5);
  for (const r of rows) assert.deepEqual([r.rls, r.anon, r.auth], [true, false, false], r.relname);
});
