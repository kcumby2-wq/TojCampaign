// The Studio in a client room (migration 059): Review, Footage drop, Creative
// board and Learn. In-process on the fake Supabase and storage. Made-up
// people, videos and links only.
//
//   node --test tests/workspace-studio.test.js

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

process.env.ADMIN_EMAILS = "kyron@toj.test";
delete process.env.ROOM_VIDEO_MAX_MB;

const express = require("express");
const session = require("express-session");
const { setSupabase } = require("../utils/supabase");
const { fakeSupabase } = require("./helpers/fake-supabase");
const { fakeStorage } = require("./helpers/fake-storage");
const U = require("../utils/workspace-studio");
const { bannedIn } = require("../utils/os");
const router = require("../routes/workspaces");

const KYRON = "kyron@toj.test", LEAD = "lead@partner.test", MEMBER = "member@partner.test", VIEW = "viewer@partner.test", COACH = "coach@other.test";
const R = "/api/workspaces/partner";
let server, base, db, store, pushes;
const jar = {};
async function call(method, p, body, cookie) {
  const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await r.json(); } catch { data = null; }
  return { status: r.status, data, cookie: (r.headers.get("set-cookie") || "").split(";")[0] };
}
async function as(email) {
  if (!jar[email]) jar[email] = (await call("POST", "/__test/session", { email, role: email === KYRON ? "admin" : "creator" })).cookie;
  return jar[email];
}
const settle = () => new Promise((r) => setTimeout(r, 5));

before(async () => {
  const app = express();
  app.use(express.json());
  app.use(session({ secret: "studio-test", resave: false, saveUninitialized: false }));
  app.post("/__test/session", (req, res) => { req.session.userEmail = req.body.email; req.session.userRole = req.body.role; res.json({ ok: true }); });
  app.use("/api/workspaces", router);
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server && server.close(); setSupabase(null); });
beforeEach(() => {
  pushes = [];
  router.notify = async (emails, payload) => { pushes.push({ emails, payload }); return { sent: 1 }; };
  const m = (id, workspace, email, name, role) => ({ id, workspace, email, name, role, status: "active" });
  db = fakeSupabase({
    workspaces: [
      { slug: "partner", name: "Partner Co", kind: "client", feeds: [], status: "active", studio_on: true },
      { slug: "other", name: "Other Camp", kind: "client", feeds: [], status: "active", studio_on: true },
      { slug: "quiet", name: "Quiet Room", kind: "partner", feeds: [], status: "active", studio_on: false },
    ],
    workspace_members: [m("m1", "partner", LEAD, "Partner lead", "lead"), m("m2", "partner", MEMBER, "Partner helper", "member"), m("m3", "partner", VIEW, "Partner viewer", "viewer"), m("m4", "other", COACH, "Coach", "lead"), m("m5", "quiet", LEAD, "Partner lead", "lead")],
    workspace_reviews: [], workspace_shoots: [], workspace_board_items: [], workspace_studio_notes: [], workspace_lessons: [], workspace_updates: [],
    workspace_tasks: [], workspace_requests: [], workspace_kits: [], workspace_intakes: [], workspace_runs: [], workspace_numbers: [], cos_shares: [], cos_queue: [], cos_decisions: [],
  });
  store = fakeStorage();
  db.storage = store;
  setSupabase(db);
});

// Kyron adds a video the way the page does: a signed place, the file, the row.
async function addVideo(extra = {}, room = "partner") {
  const k = await as(KYRON);
  const up = await call("POST", `/api/workspaces/${room}/reviews/upload`, { bytes: 1000 }, k);
  assert.equal(up.status, 200);
  store.put(U.BUCKET, U.videoKey(room, up.data.id), Buffer.alloc(1000), "video/mp4");
  return call("POST", `/api/workspaces/${room}/reviews`, { id: up.data.id, title: "Quiet feet", caption: "Hurdles first, ball second.", set_name: "Session 1", saved_to: "/Client/Session 1", consent_ok: true, ...extra }, k);
}
const shoot = (extra = {}) => ({ name: "Session 11", source_url: "https://www.dropbox.com/scl/fo/abc/xyz?rlkey=1", releases: "everyone", minors: "not_sure", ...extra });

// ── The switch ──────────────────────────────────────────────────────────
test("off until Kyron turns it on: members get nothing, Kyron gets it ready", async () => {
  const lead = await as(LEAD), kyron = await as(KYRON), Q = "/api/workspaces/quiet";
  for (const p of ["/reviews", "/shoots", "/board", "/learn"]) {
    const r = await call("GET", Q + p, undefined, lead);
    assert.deepEqual([r.status, r.data.error], [409, "studio_off"], p);
    assert.equal((await call("GET", Q + p, undefined, kyron)).status, 200, p + " for Kyron");
  }
  assert.equal((await call("POST", Q + "/shoots", shoot(), lead)).data.error, "studio_off");
  assert.deepEqual((await call("GET", Q, undefined, lead)).data.studio, { ready: false, on: false }, "a member isn't told it's there");
  assert.equal((await call("GET", Q, undefined, kyron)).data.studio.ready, true);
  // Getting it ready says nothing in the history everyone reads.
  await addVideo({}, "quiet");
  await call("POST", Q + "/board", { board: "Retreat", kind: "brief", title: "Why we're filming" }, kyron);
  assert.equal(db.tables.workspace_updates.length, 0);
  assert.equal((await call("PATCH", Q + "/studio", { on: true }, lead)).status, 403);
  assert.equal((await call("PATCH", Q + "/studio", { on: "yes" }, kyron)).data.error, "invalid_switch");
  assert.equal((await call("PATCH", Q + "/studio", { on: true }, kyron)).data.studio_on, true);
  assert.equal((await call("GET", Q + "/reviews", undefined, lead)).status, 200);
  assert.equal((await call("GET", Q, undefined, lead)).data.studio.on, true);
  await addVideo({ title: "Now they see it" }, "quiet");
  assert.deepEqual(db.tables.workspace_updates.map((u) => u.body.slice(0, 18)), ["Turned the Studio ", "Added a video to r"]);
});

// ── Review ──────────────────────────────────────────────────────────────
test("only Kyron adds a video, it needs consent, and its file has to be there", async () => {
  const lead = await as(LEAD), k = await as(KYRON);
  assert.equal((await call("POST", R + "/reviews/upload", { bytes: 10 }, lead)).status, 403);
  assert.equal((await call("POST", R + "/reviews/upload", { bytes: 51 * 1024 * 1024 }, k)).data.error, "video_too_big");
  const up = await call("POST", R + "/reviews/upload", { bytes: 10 }, k);
  assert.equal((await call("POST", R + "/reviews", { id: up.data.id, title: "x", consent_ok: true }, k)).data.error, "not_uploaded");
  const no = await addVideo({ consent_ok: false });
  assert.deepEqual([no.status, no.data.error], [400, "consent_needed"]);
  assert.equal(store.objects.size, 0, "a refused video leaves no file behind");
  const hype = await addVideo({ caption: "Elite work" });
  assert.deepEqual([hype.data.error, hype.data.words], ["banned_words", ["elite"]]);
  const ok = await addVideo({ title: "Feet, call 813-555-0100" });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.review.title, "Feet, call [contact removed]");
  const again = await call("POST", R + "/reviews", { id: ok.data.review.id, title: "x", consent_ok: true }, k);
  assert.equal(again.data.error, "already_added");
  assert.equal(store.objects.size, 1, "and the first one's file stays");
});

test("the room watches through a link that runs out, and sees names, never emails or file keys", async () => {
  await addVideo();
  const r = await call("GET", R + "/reviews", undefined, await as(VIEW));
  assert.equal(r.status, 200);
  assert.match(r.data.reviews[0].url, /^https:\/\/store\.test\/object\/sign\/room-videos\/rooms\/partner\/.+\?t=3600/);
  const text = JSON.stringify(r.data);
  assert.ok(!text.includes("object_key") && !text.includes(KYRON));
  assert.equal(r.data.reviews[0].notes[0].by, "Kyron");
});

test("two yeses: the room's, then Kyron's, then posted", async () => {
  const { id } = (await addVideo()).data.review;
  const lead = await as(LEAD), k = await as(KYRON), v = R + "/reviews/" + id;
  assert.equal((await call("POST", v + "/posted", {}, k)).data.error, "two_yeses");
  assert.equal((await call("POST", v + "/answer", { answer: "approve" }, await as(VIEW))).status, 403);
  assert.equal((await call("POST", v + "/answer", { answer: "maybe" }, lead)).data.error, "invalid_answer");
  assert.equal((await call("POST", v + "/answer", { answer: "approve" }, lead)).data.review.status, "approved");
  assert.equal((await call("POST", v + "/posted", {}, k)).data.error, "two_yeses", "the room's yes alone posts nothing");
  assert.equal((await call("POST", v + "/clear", {}, lead)).status, 403);
  assert.equal((await call("POST", v + "/clear", {}, k)).data.review.status, "cleared");
  assert.equal((await call("POST", v + "/posted", { url: "http://x.test" }, k)).data.error, "invalid_link");
  assert.equal((await call("POST", v + "/posted", { url: "https://www.instagram.com/p/x" }, k)).data.review.status, "posted");
  assert.equal((await call("POST", v + "/answer", { answer: "no" }, lead)).data.error, "already_posted");
  await settle();
  assert.equal(pushes.length, 1);
  assert.deepEqual(pushes[0].emails, [KYRON]);
  assert.ok(!/Partner|Quiet|partner/.test(JSON.stringify(pushes[0].payload)), "a count, never the room or the video");
});

test("Kyron's yes can come first: the video still waits on the room, whose yes clears it", async () => {
  const { id } = (await addVideo()).data.review;
  const lead = await as(LEAD), k = await as(KYRON), v = R + "/reviews/" + id;
  const early = (await call("POST", v + "/clear", {}, k)).data.review;
  assert.deepEqual([early.status, !!early.cleared_at], ["review", true], "one yes clears nothing");
  assert.equal((await call("POST", v + "/posted", {}, k)).data.error, "two_yeses");
  assert.equal((await call("POST", v + "/clear", {}, k)).status, 200);
  assert.equal(db.tables.workspace_studio_notes.filter((n) => n.answer === "clear").length, 1, "said once");
  // Taken back, the room's yes is the first one again.
  assert.equal((await call("POST", v + "/clear", { yes: false }, k)).data.review.cleared_at, null);
  assert.equal((await call("POST", v + "/clear", { yes: false }, k)).data.error, "not_open");
  assert.equal((await call("POST", v + "/clear", { yes: false }, lead)).status, 403);
  await call("POST", v + "/clear", {}, k);
  assert.equal((await call("POST", v + "/answer", { answer: "approve" }, lead)).data.review.status, "cleared");
  await settle();
  assert.match(pushes.at(-1).payload.body, /cleared to post/);
  assert.equal((await call("POST", v + "/posted", {}, k)).data.review.status, "posted");
});

test("the room's change takes Kyron's early yes with it, and his next yes asks the room again", async () => {
  const { id } = (await addVideo()).data.review;
  const lead = await as(LEAD), k = await as(KYRON), v = R + "/reviews/" + id;
  await call("POST", v + "/clear", {}, k);
  const c = await call("POST", v + "/answer", { answer: "changes", note: "Hold the catch longer", at_second: 5.6 }, lead);
  assert.deepEqual([c.data.review.status, c.data.review.cleared_at], ["changes", null]);
  const n = (await call("GET", R + "/reviews", undefined, lead)).data.reviews[0].notes.at(-1);
  assert.deepEqual([n.answer, n.at_second, n.body], ["changes", 5, "Hold the catch longer"]);
  const again = (await call("POST", v + "/clear", {}, k)).data.review;
  assert.deepEqual([again.status, again.room_yes_at], ["review", null]);
  assert.equal((await call("POST", v + "/answer", { answer: "approve" }, lead)).data.review.status, "cleared");
});

test("a video carries its timeline, checked and trimmed, set by Kyron only", async () => {
  const { id } = (await addVideo()).data.review, lead = await as(LEAD), k = await as(KYRON), p = `${R}/reviews/${id}/timeline`;
  const good = { seconds: 21.54, clips: [{ a: 4, b: 6, name: "The catch" }, { a: 0, b: 4, name: "" }, { a: 30, b: 31, name: "past the end" }], light: [{ a: 0, b: 1.2 }], lines: [{ a: 3, b: 90, text: "Catch the ball. Call 555-201-9988" }], wave: [0, 50.4, 100], lufs: -14.23, peak: -4.8, footage: 89, extra: "x" };
  assert.equal((await call("PUT", p, good, lead)).status, 403);
  assert.equal((await call("PUT", p, good, k)).status, 200);
  const t = (await call("GET", R + "/reviews", undefined, lead)).data.reviews[0].timeline;
  assert.deepEqual(t.clips, [{ a: 0, b: 4, name: "Clip" }, { a: 4, b: 6, name: "The catch" }]);
  assert.deepEqual([t.seconds, t.light, t.wave, t.lufs, t.peak, t.footage, t.extra], [21.54, [{ a: 0, b: 1.2 }], [0, 50, 100], -14.2, -4.8, 89, undefined]);
  assert.equal(t.lines[0].b, 21.54);
  assert.ok(!/555/.test(t.lines[0].text), "phone numbers are taken out");
  for (const bad of [{}, { seconds: "9" }, { seconds: 9, wave: [1, 200] }, { seconds: 9, clips: [{ a: 3, b: 2 }] }, { seconds: 9, lines: [{ a: 0, b: 1, text: "" }] }, { seconds: 9, lufs: "loud" }, { seconds: 9, wave: Array(601).fill(1) }]) assert.equal((await call("PUT", p, bad, k)).data.error, "invalid_timeline", JSON.stringify(bad).slice(0, 60));
  assert.equal((await call("PUT", `/api/workspaces/other/reviews/${id}/timeline`, good, k)).status, 404);
});

test("before 060 Review opens as it did, without timelines", async () => {
  await addVideo();
  const from = db.from;
  db.from = (name) => {
    const q = from(name);
    if (name !== "workspace_reviews") return q;
    const gone = () => { q.then = (r) => Promise.resolve({ data: null, error: { code: "42703", message: "column workspace_reviews.timeline does not exist" } }).then(r); };
    const sel = q.select.bind(q), up = q.update.bind(q);
    q.select = (cols) => { sel(cols); if (/timeline/.test(cols || "")) gone(); return q; };
    q.update = (row) => { up(row); if ("timeline" in row) gone(); return q; };
    return q;
  };
  const k = await as(KYRON), r = await call("GET", R + "/reviews", undefined, k);
  assert.deepEqual([r.status, r.data.reviews.length, r.data.reviews[0].timeline], [200, 1, null]);
  assert.equal((await call("PUT", `${R}/reviews/${r.data.reviews[0].id}/timeline`, { seconds: 9 }, k)).data.error, "timeline_not_set_up");
});

test("a yes can be taken back until it's posted, and Kyron's goes with it", async () => {
  const { id } = (await addVideo()).data.review;
  const lead = await as(LEAD), k = await as(KYRON), v = R + "/reviews/" + id;
  await call("POST", v + "/answer", { answer: "approve" }, lead);
  await call("POST", v + "/clear", {}, k);
  assert.equal((await call("POST", v + "/answer", { answer: "changes" }, lead)).data.error, "say_what_to_change");
  assert.equal((await call("POST", v + "/answer", { answer: "changes", note: "Start the replay earlier" }, lead)).data.review.status, "changes");
  const row = db.tables.workspace_reviews[0];
  assert.deepEqual([row.room_yes_at, row.cleared_at, row.cleared_by], [null, null, null]);
  assert.equal((await call("POST", v + "/posted", {}, k)).data.error, "two_yeses");
  const said = (await call("GET", R + "/reviews", undefined, lead)).data.reviews[0].notes.filter((n) => n.kind === "answer").map((n) => [n.by, n.answer]);
  assert.deepEqual(said, [["You", "approve"], ["Kyron", "clear"], ["You", "changes"]], "every answer is kept");
  // Kyron records a yes given another way only with how it came.
  assert.equal((await call("POST", v + "/answer", { answer: "approve" }, k)).data.error, "say_how_they_said_yes");
  assert.equal((await call("POST", v + "/answer", { answer: "approve", note: "By text, Dec 20" }, k)).data.review.status, "approved");
});

test("a new version starts over, keeps the history and closes the old one", async () => {
  const one = (await addVideo()).data.review, lead = await as(LEAD);
  await call("POST", `${R}/reviews/${one.id}/answer`, { answer: "approve" }, lead);
  const two = await addVideo({ replaces: one.id, set_name: "" });
  assert.deepEqual([two.data.review.version, two.data.review.status, two.data.review.set_name], [2, "review", "Session 1"]);
  const list = (await call("GET", R + "/reviews", undefined, lead)).data.reviews;
  const old = list.find((x) => x.id === one.id);
  assert.deepEqual([old.status, old.url], ["replaced", null]);
  assert.equal((await call("POST", `${R}/reviews/${one.id}/answer`, { answer: "no" }, lead)).data.error, "not_open");
  assert.equal((await addVideo({ replaces: one.id })).data.error, "cant_replace");
});

test("taking one down deletes every version's file and keeps the rows", async () => {
  const one = (await addVideo()).data.review, two = (await addVideo({ replaces: one.id })).data.review, other = (await addVideo({ title: "Another" })).data.review;
  assert.equal(store.objects.size, 3);
  assert.equal((await call("POST", `${R}/reviews/${one.id}/remove`, {}, await as(LEAD))).status, 403);
  const r = await call("POST", `${R}/reviews/${one.id}/remove`, {}, await as(KYRON));
  assert.deepEqual(r.data, { removed: 2, was_posted: false }, "from the old one, the newer goes too");
  assert.deepEqual([...store.objects.keys()], [`${U.BUCKET}/${U.videoKey("partner", other.id)}`]);
  const rows = db.tables.workspace_reviews.filter((x) => x.id !== other.id);
  assert.ok(rows.every((x) => x.status === "removed" && x.object_key === null));
  assert.equal(two.version, 2);
});

test("if storage won't delete the file, nothing says it's gone", async () => {
  const { id } = (await addVideo()).data.review;
  const from = store.from;
  db.storage = { from: (b) => ({ ...from(b), remove: async () => ({ data: null, error: { message: "down" } }) }) };
  const r = await call("POST", `${R}/reviews/${id}/remove`, {}, await as(KYRON));
  assert.deepEqual([r.status, r.data.error], [503, "take_down_failed"]);
  assert.equal(db.tables.workspace_reviews[0].status, "review");
});

test("notes keep the second they're about", async () => {
  const { id } = (await addVideo()).data.review, lead = await as(LEAD), p = `${R}/reviews/${id}/notes`;
  assert.equal((await call("POST", p, { body: " " }, lead)).data.error, "note_required");
  assert.equal((await call("POST", p, { body: "x", at_second: -4 }, lead)).data.error, "invalid_time");
  const n = await call("POST", p, { body: "Start the replay at the plant foot", at_second: 4.8 }, lead);
  assert.deepEqual([n.status, n.data.note.at_second, n.data.note.by], [201, 4, "You"]);
  assert.equal((await call("POST", p, { body: "x" }, await as(VIEW))).status, 403);
});

// ── The walls between rooms ─────────────────────────────────────────────
test("another room's video, shoot or board item doesn't exist for you", async () => {
  const { id } = (await addVideo()).data.review, lead = await as(LEAD), coach = await as(COACH);
  const s = (await call("POST", R + "/shoots", shoot(), lead)).data.shoot.id;
  const b = (await call("POST", R + "/board", { board: "Retreat", kind: "shot", title: "Wide of the field" }, lead)).data.item.id;
  for (const [what, x] of [["reviews", id], ["shoots", s], ["board", b]]) {
    assert.equal((await call("GET", `${R}/${what}`, undefined, coach)).status, 404, what);
    assert.equal((await call("POST", `/api/workspaces/other/${what}/${x}/notes`, { body: "hi" }, coach)).status, 404, what + " by its id from my room");
  }
  assert.equal((await call("POST", `/api/workspaces/other/reviews/${id}/answer`, { answer: "approve" }, coach)).status, 404);
  assert.equal((await call("PATCH", `/api/workspaces/other/board/${b}`, { status: "done" }, coach)).status, 404);
  assert.equal((await call("POST", `/api/workspaces/other/reviews/${id}/remove`, {}, await as(KYRON))).status, 404);
  assert.equal((await addVideo({ replaces: id }, "other")).status, 404, "nor can a version replace one from another room");
  assert.equal((await call("GET", R + "/reviews")).status, 401);
});

// ── Footage drop ────────────────────────────────────────────────────────
test("a shoot is a Dropbox or Drive link, with what they know about releases", async () => {
  const lead = await as(LEAD), post = (b) => call("POST", R + "/shoots", shoot(b), lead);
  for (const u of ["http://www.dropbox.com/x", "https://evil.test/dropbox.com", "https://dropbox.com.evil.test/x", "https://user:pw@dropbox.com/x", "javascript:alert(1)", ""]) assert.equal((await post({ source_url: u })).data.error, "footage_link", u);
  assert.equal((await post({ releases: undefined })).data.error, "say_releases");
  assert.equal((await post({ minors: "maybe" })).data.error, "say_minors");
  assert.equal((await post({ shot_on: "2026-02-30" })).data.error, "invalid_due");
  const ok = await post({ source_url: "https://drive.google.com/drive/folders/1abc8135550100", shot_on: "2026-12-20" });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.shoot.source_url, "https://drive.google.com/drive/folders/1abc8135550100", "a link is never rewritten");
  assert.deepEqual([ok.data.shoot.status, ok.data.shoot.consent], ["sent", "not_checked"]);
  await settle();
  assert.equal(pushes.length, 1);
  assert.ok(!/Session 11|Partner|partner/.test(JSON.stringify(pushes[0].payload)));
});

test("consent comes before cutting, and the counts add up", async () => {
  const lead = await as(LEAD), k = await as(KYRON);
  const { id } = (await call("POST", R + "/shoots", shoot(), lead)).data.shoot, p = `${R}/shoots/${id}`;
  assert.equal((await call("PATCH", p, { status: "cutting" }, lead)).status, 403);
  assert.equal((await call("PATCH", p, { status: "cutting" }, k)).data.error, "consent_first");
  assert.equal((await call("PATCH", p, { clips: 10, labeled: 11 }, k)).data.error, "counts_dont_add_up");
  assert.equal((await call("PATCH", p, { clips: 10, held: 2, consent: "cleared" }, k)).data.error, "held_clips");
  const r = await call("PATCH", p, { clips: "10", labeled: 10, held: 2, consent: "some_held", status: "cutting", save_to: "/Client/Session 11", team_note: "Two clips wait on a release." }, k);
  assert.deepEqual([r.status, r.data.shoot.status, r.data.shoot.held], [200, "cutting", 2]);
  assert.equal((await call("PATCH", p, { consent: "not_checked" }, k)).data.error, "consent_first", "nor can it be unchecked while it's cut");
  assert.equal((await call("POST", p + "/drop", {}, lead)).data.error, "already_cutting");
  const seen = (await call("GET", R + "/shoots", undefined, lead)).data.shoots[0];
  assert.match(seen.notes_list[0].body, /Being cut\. Some clips held for consent\./);
});

test("you can call off your own shoot, not someone else's", async () => {
  const { id } = (await call("POST", R + "/shoots", shoot(), await as(LEAD))).data.shoot;
  assert.equal((await call("POST", `${R}/shoots/${id}/drop`, {}, await as(MEMBER))).data.error, "not_your_shoot");
  assert.equal((await call("POST", `${R}/shoots/${id}/drop`, {}, await as(LEAD))).data.shoot.status, "dropped");
  assert.equal(db.tables.workspace_shoots.length, 1, "nothing is deleted");
});

// ── Creative board ──────────────────────────────────────────────────────
test("both sides build the board; anyone ticks a shot, only its author or Kyron changes it", async () => {
  const lead = await as(LEAD), member = await as(MEMBER), k = await as(KYRON), add = (b, c) => call("POST", R + "/board", { board: "Retreat", kind: "shot", title: "Wide of the field", ...b }, c);
  assert.equal((await add({ kind: "poem" }, lead)).data.error, "invalid_kind");
  assert.equal((await add({ board: "" }, lead)).data.error, "board_required");
  assert.equal((await add({ link_url: "javascript:alert(1)" }, lead)).data.error, "invalid_link");
  const { id } = (await add({ link_url: "https://example.test/ref" }, lead)).data.item, p = `${R}/board/${id}`;
  assert.equal((await add({ kind: "brief", title: "Why we're filming" }, k)).status, 201);
  assert.equal((await call("PATCH", p, { status: "done" }, member)).data.item.status, "done");
  assert.equal((await call("PATCH", p, { title: "Mine now" }, member)).data.error, "not_your_item");
  assert.equal((await call("PATCH", p, { status: "dropped" }, member)).data.error, "not_your_item");
  assert.equal((await call("PATCH", p, { status: "dropped" }, k)).data.item.status, "dropped");
  assert.equal((await call("PATCH", p, { status: "open" }, member)).data.error, "not_your_item", "putting it back is theirs too");
  assert.equal((await call("PATCH", p, { status: "open" }, lead)).data.item.status, "open");
  assert.equal((await call("GET", R + "/board", undefined, lead)).data.items.length, 2);
});

// ── Learn ───────────────────────────────────────────────────────────────
test("a lesson is done by doing it, and each person's work is their own", async () => {
  const lead = await as(LEAD), member = await as(MEMBER), k = await as(KYRON);
  const of = async (c) => Object.fromEntries((await call("GET", R + "/learn", undefined, c)).data.lessons.map((l) => [l.key, l]));
  assert.ok(Object.values(await of(lead)).every((l) => !l.done));
  await call("POST", R + "/shoots", shoot(), lead);
  const { id } = (await addVideo()).data.review;
  await call("POST", `${R}/reviews/${id}/notes`, { body: "No time on this one" }, lead);
  let L = await of(lead);
  assert.deepEqual([L["send-footage"].done, L["give-notes"].done], [true, false], "a note with no time isn't the lesson");
  await call("POST", `${R}/reviews/${id}/notes`, { body: "Hold this", at_second: 0 }, lead);
  assert.equal((await of(lead))["give-notes"].done, true);
  assert.equal((await of(member))["send-footage"].done, false);
  const put = (key, body, c) => call("PUT", `${R}/learn/${key}`, { body }, c);
  assert.equal((await put("send-footage", "done", lead)).data.error, "do_it_in_the_room");
  assert.equal((await put("nope", "x", lead)).status, 404);
  assert.deepEqual((await put("write-a-true-caption", "Next-level feet", lead)).data, { error: "banned_words", words: ["next-level"] });
  assert.equal((await put("write-your-standard", "Feet at the break", lead)).status, 200);
  assert.equal((await put("write-your-standard", "Feet at the break: plant under the hip", lead)).status, 200);
  assert.equal(db.tables.workspace_lessons.length, 1);
  assert.equal((await of(member))["write-your-standard"].team.length, 0, "a teammate doesn't read it");
  assert.ok(!JSON.stringify(await of(member)).includes("under the hip"));
  assert.deepEqual((await of(k))["write-your-standard"].team.map((t) => [t.by, t.body]), [["Partner lead", "Feet at the break: plant under the hip"]]);
  assert.equal((await put("write-your-standard", "x", await as(VIEW))).status, 403);
});

test("the lessons keep the house words and name no partner", () => {
  const text = JSON.stringify(U.LESSONS);
  assert.deepEqual(bannedIn(text), []);
  assert.doesNotMatch(text, /TOJ|Trail of Joy|Hooks|Pylon|Subject/i, "every room reads these");
  assert.equal(new Set(U.LESSONS.map((l) => l.key)).size, U.LESSONS.length);
});

// ── Home, and before the database update ────────────────────────────────
test("Home counts what waits on each side", async () => {
  const a = (await addVideo()).data.review, lead = await as(LEAD);
  await addVideo({ title: "Second" });
  await call("POST", `${R}/reviews/${a.id}/answer`, { answer: "approve" }, lead);
  await call("POST", R + "/shoots", shoot(), lead);
  assert.deepEqual((await call("GET", R, undefined, lead)).data.studio, { ready: true, on: true, yours: 1, review: 1, approved: 1, cleared: 0, changes: 0, sent: 1, shoots: 1 });
  assert.equal((await call("GET", R, undefined, await as(VIEW))).data.studio.yours, 0, "a viewer owes no answer");
  const k = await as(KYRON), his = async () => (await call("GET", R, undefined, k)).data.studio.yours;
  assert.equal(await his(), 2, "his yes can come first");
  await call("POST", `${R}/reviews/${db.tables.workspace_reviews.find((x) => x.status === "review").id}/clear`, {}, k);
  assert.equal(await his(), 1);
  const path_ = (await call("GET", R + "/learn", undefined, lead)).data.path;
  assert.deepEqual(path_.map((s) => s.now), [1, 0, 0, 1, 1, 0]);
});

test("before 059 the room opens as it did, with no Studio", async () => {
  for (const w of db.tables.workspaces) delete w.studio_on; // the column isn't there yet
  const from = db.from;
  db.from = (name) => {
    if (/^workspace_(reviews|shoots|board_items|studio_notes|lessons)$/.test(name)) { const e = { then: (r) => Promise.resolve({ data: null, error: { code: "42P01", message: `relation "${name}" does not exist` } }).then(r) }; return new Proxy(e, { get: (t, p) => (p === "then" ? t.then : () => e2) }); }
    const q = from(name);
    if (name !== "workspaces") return q;
    const sel = q.select.bind(q);
    q.select = (cols) => { sel(cols); if (/studio_on/.test(cols || "")) { q.then = (r) => Promise.resolve({ data: null, error: { code: "42703", message: "column workspaces.studio_on does not exist" } }).then(r); } return q; };
    return q;
  };
  const e2 = new Proxy({}, { get: (t, p) => (p === "then" ? (r) => Promise.resolve({ data: null, error: { code: "42P01", message: "relation does not exist" } }).then(r) : () => e2) });
  const r = await call("GET", R, undefined, await as(LEAD));
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.studio, { ready: false, on: false });
  assert.equal(r.data.workspace.studio_on, false);
  assert.equal((await call("GET", R + "/reviews", undefined, await as(KYRON))).data.error, "workspaces_not_set_up");
});

test("the page has a word for every answer the Studio can give", () => {
  const page = fs.readFileSync(path.join(__dirname, "..", "public", "admin", "workspace.html"), "utf8");
  const src = ["routes/workspace-studio.js", "utils/workspace-studio.js"].map((f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8")).join("\n");
  const codes = new Set([...src.matchAll(/error: "([a-z_]+)"/g)].map((m) => m[1]).concat(["already_posted", "not_open"]));
  for (const skip of ["nothing_to_change", "invalid_status", "invalid_consent", "invalid_time", "do_it_in_the_room", "banned_words"]) codes.delete(skip); // the page can't cause these, or says them itself
  for (const c of codes) assert.match(page, new RegExp(`\\b${c}: "`), c);
});
