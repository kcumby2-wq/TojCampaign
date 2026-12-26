// The Slate in the Creative Studio (migration 061): Kyron rates each piece,
// and the slate's agents bring pieces and read his answers with a one-hour
// slip. In-process on the fake Supabase and storage. Made-up pieces only.
//
//   node --test tests/social-slate.test.js

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

process.env.ADMIN_EMAILS = "kyron@toj.test";
const express = require("express");
const session = require("express-session");
const { setSupabase } = require("../utils/supabase");
const { fakeSupabase } = require("./helpers/fake-supabase");
const { fakeStorage } = require("./helpers/fake-storage");
const U = require("../utils/studio-slate");
const router = require("../routes/studio-slate");

const KYRON = "kyron@toj.test", LEAD = "lead@partner.test", SLIP = "a".repeat(64);
const hash = (s) => crypto.createHash("sha256").update(s).digest("hex");
let server, base, db, store;
const jar = {};
async function call(method, p, body, headers = {}) {
  const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await r.json(); } catch { data = null; }
  return { status: r.status, data, cookie: (r.headers.get("set-cookie") || "").split(";")[0] };
}
async function as(email) {
  if (!jar[email]) jar[email] = (await call("POST", "/__test/session", { email, role: email === KYRON ? "admin" : "creator" })).cookie;
  return { Cookie: jar[email] };
}
const kyron = async (method, p, body) => call(method, "/api/slate" + p, body, await as(KYRON));
const agent = (method, p, body, slip = SLIP) => call(method, "/api/slate/agent" + p, body, { "x-slate-slip": slip });
const piece = (extra = {}) => ({ id: "2030-01-02-01", day: "2030-01-02", n: 1, lane: "TOJ", format: "carousel", aspect: "4:5", title: "Three rules", hook: "Three rules", caption: "One job.", hashtags: ["#edit"], platforms: ["Instagram feed"], check: "pass", check_notes: "No athletes.", consent: "no_athletes", files: [{ type: "image/jpeg", bytes: 10 }, { type: "image/jpeg", bytes: 12 }], ...extra });
async function add(...list) {
  const r = await agent("POST", "/pieces", { pieces: list.length ? list : [piece()] });
  for (const p of r.data.pieces) for (const u of p.uploads || []) { const k = /slate-media\/(slate\/[^?]+)/.exec(u.url)[1]; store.put(U.BUCKET, k, Buffer.alloc(10), "image/jpeg"); }
  return r;
}
const row = (id = "2030-01-02-01") => db.tables.slate_pieces.find((p) => p.id === id);
const accounts = { connected: [{ id: "29390000000000001", name: "studio", platform: "INSTAGRAM", canPublish: true }, { id: "UC-one", name: "@films", platform: "YOUTUBE", canPublish: true }] };
const posting = { lanes: { "29390000000000001": "TOJ", "UC-one": "Subject Medias" }, youtube_privacy: "", tiktok: {}, per_day: 3, windows: ["11:30", "19:30"] };
const quota = { "Sky's the Limit": 4, Pylon: 1, "Subject Medias": 2, TOJ: 2, Agency: 1 };

before(async () => {
  const app = express();
  app.use(express.json());
  app.use(session({ secret: "slate-test", resave: false, saveUninitialized: false }));
  app.post("/__test/session", (req, res) => { req.session.userEmail = req.body.email; req.session.userRole = req.body.role; res.json({ ok: true }); });
  app.use("/api/slate", router);
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server && server.close(); setSupabase(null); });
beforeEach(() => {
  db = fakeSupabase({
    slate_pieces: [], slate_settings: [], slate_clips: [],
    slate_slips: [{ token_hash: hash(SLIP), made_for: "test", expires_at: new Date(Date.now() + 36e5).toISOString() }, { token_hash: hash("b".repeat(64)), made_for: "old", expires_at: new Date(Date.now() - 1000).toISOString() }],
    workspaces: [{ slug: "skys-the-limit", name: "Sky's the Limit", status: "active" }],
    workspace_reviews: [{ id: "1", workspace: "skys-the-limit", status: "review", cleared_at: null }, { id: "2", workspace: "skys-the-limit", status: "review", cleared_at: "2030-01-01T00:00:00Z" }, { id: "3", workspace: "skys-the-limit", status: "approved", cleared_at: null }],
  });
  store = fakeStorage();
  db.storage = store;
  setSupabase(db);
});

// ── Who gets in ─────────────────────────────────────────────────────────
test("only Kyron opens the slate, a client doesn't, and a slip opens only the agents' side", async () => {
  assert.equal((await call("GET", "/api/slate")).status, 401);
  assert.deepEqual([(await call("GET", "/api/slate", undefined, await as(LEAD))).status, (await call("GET", "/api/slate/clips", undefined, await as(LEAD))).data.error], [403, "owner_only"]);
  assert.equal((await kyron("GET", "")).status, 200);
  for (const s of ["", "b".repeat(64), "c".repeat(64), SLIP.toUpperCase(), "a".repeat(63)]) assert.equal((await agent("GET", "", undefined, s)).status, 401, "slip " + s.slice(0, 3));
  assert.equal((await agent("GET", "")).status, 200);
  assert.equal((await call("GET", "/api/slate", undefined, { "x-slate-slip": SLIP })).status, 401, "a slip isn't a sign-in");
  assert.equal((await call("POST", "/api/slate/agent/pieces", { pieces: [piece()] }, await as(KYRON))).status, 401, "a sign-in isn't a slip");
});

// ── Pieces in ───────────────────────────────────────────────────────────
test("an agent adds a piece, puts its files in place, and Kyron sees it", async () => {
  const r = await add();
  assert.deepEqual([r.status, r.data.pieces[0].added, r.data.pieces[0].uploads.length], [200, true, 2]);
  const d = (await kyron("GET", "")).data, p = d.pieces[0];
  assert.deepEqual([p.status, p.title, p.media.length, p.media.every((m) => /^https:/.test(m.url)), p.room], ["review", "Three rules", 2, true, "toj"]);
  assert.deepEqual(d.films, [{ slug: "skys-the-limit", name: "Sky's the Limit", waiting: 2 }], "the films that wait on him");
  // Sent again: nothing new, nothing to upload.
  const again = await agent("POST", "/pieces", { pieces: [piece({ title: "Four rules" })] });
  assert.deepEqual([again.data.pieces[0].added, again.data.pieces[0].uploads.length, db.tables.slate_pieces.length, row().title], [false, 0, 1, "Four rules"]);
});
test("what isn't a piece is refused, one by one", async () => {
  const r = await agent("POST", "/pieces", { pieces: [piece({ id: "../x" }), piece({ lane: "Other" }), piece({ day: "2030-13-40" }), piece({ title: " " }), piece({ files: [{ type: "text/html", bytes: 5 }] }), piece({ files: [{ type: "video/mp4", bytes: 60 * 1024 * 1024 }] }), piece({ id: "ok-1" })] });
  assert.deepEqual(r.data.pieces.map((p) => p.error || "ok"), ["invalid_id", "invalid_lane", "invalid_day", "title_required", "invalid_file", "invalid_file", "ok"]);
  assert.equal((await agent("POST", "/pieces", { pieces: [] })).status, 400);
  await agent("POST", "/pieces", { pieces: [piece({ id: "c-1", lane: "Sky’s the Limit", caption: "Call 214-555-0188 or write a@b.co", check: "what" })] });
  assert.deepEqual([row("c-1").lane, /555|a@b/.test(row("c-1").caption), row("c-1").check_state], ["Sky's the Limit", false, "fix"], "contacts out, and an odd check isn't a pass");
});
test("an agent can't answer for Kyron, or change a piece he has answered", async () => {
  for (const status of ["approved", "scheduled", "posted", "rejected", "changes"]) assert.equal((await agent("POST", "/pieces", { pieces: [piece({ id: "n-1", status })] })).data.pieces[0].error, "not_yours_to_change", status);
  assert.equal(row("n-1"), undefined);
  await add();
  for (const status of ["approved", "scheduled", "posted"]) assert.equal((await agent("POST", "/pieces", { pieces: [piece({ status })] })).data.pieces[0].error, "not_yours_to_change", status);
  await kyron("POST", "/pieces/2030-01-02-01/answer", { answer: "no", note: "Too plain." });
  assert.equal((await agent("POST", "/pieces", { pieces: [piece({ title: "Sneaky" })] })).data.pieces[0].error, "not_yours_to_change");
  assert.deepEqual([row().status, row().title], ["rejected", "Three rules"]);
});

// ── Kyron's answers ─────────────────────────────────────────────────────
test("yes, change it and no, each with his name on it, and undo", async () => {
  await add();
  const A = "/pieces/2030-01-02-01/answer";
  assert.equal((await kyron("POST", A, { answer: "change" })).data.error, "say_what_to_change");
  assert.equal((await kyron("POST", A, { answer: "maybe" })).data.error, "invalid_answer");
  assert.equal((await kyron("POST", "/pieces/nope/answer", { answer: "yes" })).status, 404);
  assert.equal((await kyron("POST", A, { answer: "yes" })).data.piece.status, "approved");
  assert.ok(row().yes_at && row().answered_by === KYRON);
  assert.equal((await kyron("POST", A, { answer: "undo" })).data.piece.status, "review");
  assert.deepEqual([row().yes_at, row().answered_by], [null, null]);
  assert.equal((await kyron("POST", A, { answer: "change", note: "Use a real rep." })).data.piece.note, "Use a real rep.");
  assert.equal((await kyron("POST", A, { answer: "no" })).data.piece.status, "rejected");
});
test("a piece with a fix note takes a second yes", async () => {
  await add(piece({ check: "fix", check_notes: "The link isn't confirmed." }));
  const r = await kyron("POST", "/pieces/2030-01-02-01/answer", { answer: "yes" });
  assert.deepEqual([r.status, r.data.error, row().status], [409, "has_fix_note", "review"]);
  assert.equal((await kyron("POST", "/pieces/2030-01-02-01/answer", { answer: "yes", sure: true })).status, 200);
});
test("the publisher schedules only after a yes; Kyron can pull it", async () => {
  await add();
  const A = "/pieces/2030-01-02-01/answer", up = (extra) => agent("POST", "/pieces", { pieces: [piece({ files: [], ...extra })] });
  await kyron("POST", A, { answer: "yes" });
  const seen = (await agent("GET", "")).data.answers;
  assert.deepEqual(seen.map((a) => [a.id, a.status]), [["2030-01-02-01", "approved"]]);
  await agent("POST", "/read", { pieces: seen.map((a) => ({ id: a.id, stamp: a.stamp })) });
  assert.equal((await agent("GET", "")).data.answers.length, 0, "read once");
  assert.equal((await up({ status: "scheduled", publish_at: "2030-01-03T16:30:00Z", accounts: ["studio"], title: "Changed" })).data.pieces[0].status, "scheduled");
  assert.deepEqual([row().status, row().title, row().accounts], ["scheduled", "Three rules", ["studio"]], "the words he approved stay");
  assert.equal((await kyron("POST", A, { answer: "no" })).data.error, "too_late");
  assert.equal((await kyron("POST", A, { answer: "pull" })).data.piece.status, "pull_requested");
  assert.equal((await kyron("POST", A, { answer: "keep" })).data.piece.status, "scheduled");
  await kyron("POST", A, { answer: "pull" });
  assert.equal((await up({ status: "pulled" })).data.pieces[0].status, "pulled");
  assert.equal((await kyron("POST", A, { answer: "yes" })).data.piece.status, "approved", "and yes again");
});
test("taking back a yes the publisher already read pulls it, and a changed answer stays unread", async () => {
  await add();
  const A = "/pieces/2030-01-02-01/answer";
  await kyron("POST", A, { answer: "yes" });
  const stamp = row().updated_at;
  await agent("POST", "/read", { pieces: [{ id: row().id, stamp }] });
  assert.equal((await kyron("POST", A, { answer: "undo" })).data.piece.status, "pull_requested");
  await agent("POST", "/read", { pieces: [{ id: row().id, stamp }] });
  assert.equal((await agent("GET", "")).data.answers[0].status, "pull_requested", "the old stamp doesn't mark the new answer read");
});
test("one he posts himself: yes first, then a link that's a link", async () => {
  await add(piece({ lane: "Pylon" }));
  const P = "/pieces/2030-01-02-01/posted";
  assert.equal((await kyron("POST", P, {})).data.error, "yes_first");
  await kyron("POST", "/pieces/2030-01-02-01/answer", { answer: "yes" });
  assert.equal((await kyron("POST", P, { url: "javascript:alert(1)" })).data.error, "invalid_link");
  const r = await kyron("POST", P, { url: "https://www.instagram.com/p/x/" });
  assert.deepEqual([r.data.piece.status, r.data.piece.posts], ["posted", [{ platform: "Post", url: "https://www.instagram.com/p/x/" }]]);
});
test("a new version takes the old one's place, unless he said yes to it", async () => {
  await add(); await kyron("POST", "/pieces/2030-01-02-01/answer", { answer: "change", note: "Bigger words." });
  await add(piece({ id: "2030-01-02-01v2", replaces: "2030-01-02-01" }));
  assert.deepEqual([row().status, row("2030-01-02-01v2").replaces], ["superseded", "2030-01-02-01"]);
  await add(piece({ id: "x-1" })); await kyron("POST", "/pieces/x-1/answer", { answer: "yes" });
  await add(piece({ id: "x-1v2", replaces: "x-1" }));
  assert.equal(row("x-1").status, "approved");
});

// ── Where a yes leads ───────────────────────────────────────────────────
test("a yes says where it goes: an account, or Kyron's own hands", () => {
  const acc = U.accountsInput(accounts), at = (lane, t, p = posting) => U.route({ lane, media: [{ t }] }, p, acc);
  assert.equal(acc[0].id, "29390000000000001", "an account's number isn't a phone number");
  assert.deepEqual(at("TOJ", "image"), { auto: true, to: "Instagram", name: "studio" });
  assert.deepEqual(at("Pylon", "image"), { auto: false, why: "no_account" });
  assert.deepEqual(at("Subject Medias", "image"), { auto: false, why: "video_only" });
  assert.deepEqual(at("Subject Medias", "video"), { auto: false, why: "needs_settings" });
  assert.equal(at("Subject Medias", "video", { ...posting, youtube_privacy: "public" }).to, "YouTube");
});

// ── Settings ────────────────────────────────────────────────────────────
test("his settings are his: an agent brings the old ones over once, then only reads", async () => {
  assert.deepEqual((await agent("POST", "/settings", { accounts, quota, posting })).data.saved, ["accounts", "quota", "posting"]);
  assert.deepEqual((await agent("POST", "/settings", { quota: { ...quota, TOJ: 30 } })).data.saved, []);
  assert.equal((await agent("GET", "")).data.quota, null, "his own hasn't changed");
  assert.equal((await kyron("PUT", "/quota", { ...quota, Pylon: 31 })).data.error, "invalid_quota");
  assert.equal((await kyron("PUT", "/quota", { ...quota, TOJ: 5 })).data.quota.total, 13);
  assert.equal((await agent("GET", "")).data.quota.lanes.TOJ, 5);
  await agent("POST", "/read", { settings: true });
  assert.equal((await agent("GET", "")).data.quota, null, "read once");
  for (const [bad, e] of [[{ windows: ["04:30"] }, "invalid_times"], [{ windows: ["23:30"] }, "invalid_times"], [{ windows: [] }, "invalid_times"], [{ lanes: { nope: "TOJ" } }, "unknown_account"], [{ per_day: 0 }, "invalid_posting"], [{ youtube_privacy: "all" }, "invalid_posting"]]) assert.equal((await kyron("PUT", "/posting", { ...posting, ...bad })).data.error, e, JSON.stringify(bad));
  assert.equal((await kyron("PUT", "/posting", { ...posting, windows: ["18:30", "12:15"] })).data.posting.windows[0], "12:15");
});

test("how much comes to him is his to set, and saving the lanes keeps it", async () => {
  assert.equal((await kyron("PUT", "/quota", { ...quota, picks: 13 })).data.error, "invalid_dial");
  assert.equal((await kyron("PUT", "/quota", { ...quota, keep_days: 3 })).data.error, "invalid_dial");
  assert.deepEqual((await kyron("PUT", "/quota", { ...quota, picks: 4, slides_full: 0 })).data.quota, { lanes: quota, total: 10, picks: 4, keep_days: 21, slides_full: 0 });
  assert.equal((await kyron("PUT", "/quota", { ...quota, TOJ: 3 })).data.quota.picks, 4);
  assert.equal((await agent("GET", "")).data.quota.slides_full, 0, "the agents read it with the lanes");
});

// ── The day's picks ─────────────────────────────────────────────────────
test("the creative read sets the order and nothing else", async () => {
  await add(piece(), piece({ id: "2030-01-02-02", title: "Hold the shot", hook: "Hold it", lane: "Pylon", taste: 88, taste_why: "Says one thing well" }));
  assert.deepEqual([row("2030-01-02-02").taste, row().taste == null], [88, true]);
  assert.equal((await agent("POST", "/taste", { reads: [] })).data.error, "send_1_to_400");
  assert.deepEqual((await agent("POST", "/taste", { reads: [{ id: "2030-01-02-01", taste: 91, taste_why: "x".repeat(300) }, { id: "2030-01-02-02", taste: 140 }, { id: "nope", taste: 5 }, null] })).data, { read: 1, left: 3 });
  assert.deepEqual([row().taste, row().taste_why.length, row().status, row("2030-01-02-02").taste], [91, 200, "review", 88]);
  const d = (await kyron("GET", "")).data;
  assert.equal(d.pieces.find((p) => p.id === "2030-01-02-02").taste_why, "Says one thing well");
  assert.deepEqual([d.line.steps.length, d.learned, d.today.dials.picks], [10, [], 6]);
  await kyron("POST", "/pieces/2030-01-02-01/answer", { answer: "yes" });
  assert.equal((await agent("POST", "/taste", { reads: [{ id: "2030-01-02-01", taste: 10 }] })).data.read, 0, "not once he has answered");
  assert.equal(row().status, "approved");
  assert.equal((await kyron("POST", "/taste", { reads: [] })).status, 404, "there's no such call on his side");
});

test("one yes covers the pieces he ticked, each with his name on it, and undo takes them all back", async () => {
  await add(piece(), piece({ id: "2030-01-02-02", title: "Two" }), piece({ id: "2030-01-02-03", title: "Three", check: "fix", check_notes: "Old date." }), piece({ id: "2030-01-02-04", title: "Four" }));
  await kyron("POST", "/pieces/2030-01-02-04/answer", { answer: "no" });
  for (const [body, e] of [[{ answer: "no", ids: ["2030-01-02-01"] }, "invalid_answer"], [{ answer: "yes" }, "pick_pieces"], [{ answer: "yes", ids: ["../x"] }, "pick_pieces"], [{ answer: "yes", ids: [...Array(13)].map((_, i) => "2030-01-02-" + (10 + i)) }, "pick_pieces"]]) assert.equal((await kyron("POST", "/answers", body)).data.error, e);
  const r = await kyron("POST", "/answers", { answer: "yes", ids: ["2030-01-02-01", "2030-01-02-02", "2030-01-02-03", "2030-01-02-04", "2030-01-02-09"] });
  assert.deepEqual(r.data.pieces.map((p) => [p.id, p.status]), [["2030-01-02-01", "approved"], ["2030-01-02-02", "approved"]]);
  assert.deepEqual(r.data.left, [{ id: "2030-01-02-03", error: "has_fix_note" }, { id: "2030-01-02-04", error: "changed_meanwhile" }, { id: "2030-01-02-09", error: "not_found" }]);
  for (const id of ["2030-01-02-01", "2030-01-02-02"]) assert.deepEqual([row(id).answered_by, !!row(id).yes_at], [KYRON, true]);
  assert.deepEqual([row("2030-01-02-03").status, row("2030-01-02-04").status], ["review", "rejected"], "a fix note still takes its own second yes, and a no stays a no");
  await kyron("POST", "/answers", { answer: "undo", ids: ["2030-01-02-01", "2030-01-02-02"] });
  assert.deepEqual([row().status, row().yes_at, row().answered_at], ["review", null, null]);
  assert.equal((await call("POST", "/api/slate/answers", { answer: "yes", ids: ["2030-01-02-01"] }, await as(LEAD))).status, 403);
  assert.equal((await call("POST", "/api/slate/answers", { answer: "yes", ids: ["2030-01-02-01"] }, { "x-slate-slip": SLIP })).status, 401, "an agent's slip can't say yes");
});

test("the line moves with an answer", async () => {
  await add();
  const yes = async () => (await kyron("GET", "/line")).data.line.steps.find((s) => s.id === "yes").n;
  assert.equal(await yes(), 0);
  await kyron("POST", "/pieces/2030-01-02-01/answer", { answer: "yes" });
  assert.equal(await yes(), 1);
  assert.equal((await call("GET", "/api/slate/line", undefined, await as(LEAD))).status, 403);
});

test("the contact sheet never ticks a piece for him, and shows every slide", () => {
  const js = fs.readFileSync(path.join(__dirname, "../public/admin/slate.js"), "utf8");
  assert.match(js, /tick\.checked = !!ticks\[p\.id\]/);
  assert.equal((js.match(/ticks\[p\.id\] = 1/g) || []).length, 2, "only by his tick, or by Tick all");
  assert.match(js, /Only what you ticked goes ahead\./);
  assert.match(js, /p\.media\.forEach\(function \(m, i\) \{ var x = el\(m\.t === "video"/);
});

// ── Consent ─────────────────────────────────────────────────────────────
test("only Kyron marks consent: his old marks come over, and an agent's never do", async () => {
  const clips = [{ id: "a", name: "C1.MP4", folder: "Session 1", lane: "Sky's the Limit", consent: "cleared", marked_by: "Kyron", marked_at: 1798000000000 }, { id: "b", name: "C2.MP4", folder: "Session 1", consent: "cleared", marked_by: "Librarian" }, { id: "c", name: "C3.MP4", consent: "cleared" }, { id: "", name: "x" }];
  assert.deepEqual((await agent("POST", "/clips", { clips })).data, { added: 3, updated: 0, refused: 1 });
  assert.deepEqual(db.tables.slate_clips.map((c) => c.consent), ["cleared", "unknown", "unknown"]);
  assert.equal((await kyron("POST", "/clips/consent", { ids: ["a"], consent: "maybe" })).data.error, "invalid_consent");
  assert.equal((await kyron("POST", "/clips/consent", { ids: [], consent: "cleared" })).data.error, "pick_clips");
  assert.deepEqual((await kyron("POST", "/clips/consent", { ids: ["b", "gone"], consent: "no_athletes" })).data, { marked: 1, consent: "no_athletes" });
  assert.deepEqual((await agent("GET", "")).data.consent.map((c) => [c.id, c.consent]), [["b", "no_athletes"]]);
  // The librarian sends the clip again: the Studio's mark stands.
  await agent("POST", "/clips", { clips: [{ ...clips[1], consent: "not_cleared", marked_by: "Kyron", folder: "Moved" }] });
  assert.deepEqual([db.tables.slate_clips[1].consent, db.tables.slate_clips[1].folder], ["no_athletes", "Moved"]);
  assert.deepEqual((await kyron("GET", "")).data.clips, { total: 3, unknown: 1, folders: 1, marked_today: 1 });
});

// ── The page ────────────────────────────────────────────────────────────
test("before the database update it says so, and the page and docs are here", async () => {
  setSupabase({ from: () => ({ select() { return this; }, in() { return this; }, order() { return this; }, gte() { return this; }, limit() { return this; }, range: async () => ({ data: null, error: { code: "42P01", message: 'relation "slate_pieces" does not exist' } }), then: (f) => f({ data: null, error: { code: "42P01" } }) }) });
  assert.deepEqual([(await kyron("GET", "")).status, (await kyron("GET", "")).data.error], [503, "slate_not_set_up"]);
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const html = read("public/admin/slate.html"), js = read("public/admin/slate.js");
  assert.match(html, /noindex, nofollow/);
  assert.match(html, /\/admin\/agents\.html/, "the old address opens the Studio");
  assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML|document\.write/, "words from a piece are never read as code");
  assert.match(read("docs/studio-slate.md"), /slip/);
});
