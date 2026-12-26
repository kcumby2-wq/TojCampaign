// The Studio's front page: today's runs on one clock (utils/studio-day.js),
// the staff-only call behind it (routes/studio-home.js), and the page itself.
//
//   node --test tests/studio-home.test.js

process.env.ADMIN_EMAILS = "kyron@toj.test";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const express = require("express");
const session = require("express-session");
const { setSupabase } = require("../utils/supabase");
const { fakeSupabase } = require("./helpers/fake-supabase");
const DAY = require("../utils/studio-day");
const router = require("../routes/studio-home");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const hm = (list) => list.map((m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`);

// ── The day ─────────────────────────────────────────────────────────────
test("a schedule's words become Eastern times", () => {
  assert.deepEqual(hm(DAY.times("Daily 6:47 AM, 12:47 PM and 5:47 PM Eastern")), ["6:47", "12:47", "17:47"]);
  assert.deepEqual(hm(DAY.times("Daily 12:05 AM")), ["0:05"]);
  assert.deepEqual(hm(DAY.times("Every 3 hours, 7:04 AM to 4:04 PM")), ["7:04", "10:04", "13:04", "16:04"]);
  assert.deepEqual(DAY.times("When asked"), []);
});

test("which weekdays a schedule runs on, and null when it isn't weekly", () => {
  assert.deepEqual(DAY.weekdays("Weekdays 7:35 AM"), [1, 2, 3, 4, 5]);
  assert.deepEqual(DAY.weekdays("Mondays and Thursdays 2:17 PM"), [1, 4]);
  assert.deepEqual(DAY.weekdays("Fridays to Mondays 9:00 AM"), [5, 6, 0, 1]);
  assert.deepEqual(DAY.weekdays("Daily 3:13 AM"), [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(DAY.weekdays("Monthly, the 1st, 10:13 AM"), null);
});

test("a clock time lands on the right instant, winter, summer and the day clocks change", () => {
  assert.equal(new Date(DAY.at("2026-12-26", 6 * 60 + 47)).toISOString(), "2026-12-26T11:47:00.000Z");
  assert.equal(new Date(DAY.at("2026-07-01", 6 * 60 + 47)).toISOString(), "2026-07-01T10:47:00.000Z");
  assert.equal(new Date(DAY.at("2027-03-14", 9 * 60)).toISOString(), "2027-03-14T13:00:00.000Z");
});

const NOW = new Date("2026-12-26T14:00:00Z"); // Saturday, 9:00 AM Eastern
const agent = (name, schedule, x = {}) => ({ id: "trig_" + name, kind: "scheduled", state: "on", name, schedule, last_status: "ok", last_run_at: "2026-12-25T10:00:00Z", synced_at: "2026-12-26T07:47:00Z", ...x });
const one = (a, seen) => DAY.runs([a], NOW, seen).map((r) => r.state);

test("each run says only what is known about it", () => {
  assert.deepEqual(one(agent("Later", "Daily 5:00 PM")), ["next"]);
  assert.deepEqual(one(agent("Since the list", "Daily 6:00 AM")), ["waiting"], "its time passed after the list was checked");
  assert.deepEqual(one(agent("Before the list", "Daily 12:30 AM")), ["missed"], "the list was checked after it, and it hadn't run");
  assert.deepEqual(one(agent("Fine", "Daily 1:00 AM", { last_run_at: "2026-12-26T06:01:00Z" })), ["ok"]);
  assert.deepEqual(one(agent("Failed", "Daily 1:00 AM", { last_run_at: "2026-12-26T06:01:00Z", last_status: "failed" })), ["failed"]);
  assert.deepEqual(one(agent("Studio desk", "Daily 6:47 AM"), [{ fits: /studio desk/i, at: [Date.parse("2026-12-26T11:52:00Z")] }]), ["ok"], "the Studio saw it work");
  assert.deepEqual(one(agent("Weekday job", "Weekdays 8:00 AM")), [], "not on a Saturday");
  assert.deepEqual(one(agent("Paused", "Daily 8:00 AM", { state: "paused" })), []);
});

test("an answer about a later run is never pinned on an earlier one", () => {
  const twice = agent("Twice", "Daily 12:30 AM and 2:00 AM", { last_run_at: "2026-12-26T07:01:00Z", last_status: "failed" });
  assert.deepEqual(one(twice), ["waiting", "failed"]);
});

// ── The call ────────────────────────────────────────────────────────────
let server, base;
const get = async (cookie) => { const r = await fetch(base + "/api/studio-home", { headers: cookie ? { Cookie: cookie } : {} }); return { status: r.status, data: await r.json().catch(() => null) }; };
const as = async (email, role) => (await fetch(base + "/__test/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, role }) })).headers.get("set-cookie").split(";")[0];
before(async () => {
  const app = express();
  app.use(express.json());
  app.use(session({ secret: "studio-home-test", resave: false, saveUninitialized: false }));
  app.post("/__test/session", (req, res) => { req.session.userEmail = req.body.email; req.session.userRole = req.body.role; res.json({ ok: true }); });
  app.use("/api/studio-home", router);
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server && server.close(); setSupabase(null); });

const film = (id, workspace, x = {}) => ({ id, workspace, title: "Film " + id, status: "review", cleared_at: null, created_at: "2026-12-2" + id + "T12:00:00Z", ...x });
const tables = () => ({
  cos_agents: [{ id: "trig_a", kind: "scheduled", state: "on", name: "Slate run A", area: "Content", schedule: "Daily 4:47 AM", last_status: "failed", last_run_at: new Date().toISOString(), synced_at: new Date().toISOString() }],
  workspaces: [{ slug: "a-club", name: "A Club", kind: "client", status: "active", studio_on: true }, { slug: "b-club", name: "B Club", kind: "client", status: "active", studio_on: false }, { slug: "old", name: "Old", status: "archived" }],
  workspace_reviews: [film("1", "b-club"), film("2", "b-club"), film("3", "b-club", { cleared_at: "2026-12-25T00:00:00Z" }), film("4", "a-club", { status: "posted" }), film("5", "b-club", { status: "approved", cleared_at: "2026-12-25T00:00:00Z" })],
  workspace_requests: [{ workspace: "a-club", status: "open" }], slate_settings: [], cos_queue: [{ ask: "ASK-1", status: "waiting" }, { ask: "ASK-2", status: "done" }],
  slate_pieces: [{ id: "p1", day: "2099-01-01", lane: "TOJ", title: "One", status: "review", check_state: "pass", media: [{ t: "image" }] }, { id: "p2", day: "2099-01-01", lane: "TOJ", title: "Two", status: "review", check_state: "fix", media: [{ t: "image" }] }, { id: "p3", day: "2099-01-01", lane: "TOJ", status: "rejected" }],
});

test("only staff can read it", async () => {
  setSupabase(fakeSupabase(tables()));
  assert.equal((await get()).status, 401);
  assert.equal((await get(await as("lead@club.test", "user"))).status, 403);
});

test("rooms with something waiting come first, and the counts match", async () => {
  setSupabase(fakeSupabase(tables()));
  const { status, data } = await get(await as("kyron@toj.test", "admin"));
  assert.equal(status, 200);
  assert.deepEqual(data.rooms.map((r) => [r.slug, r.films, r.requests]), [["b-club", 3, 0], ["a-club", 0, 1]], "his yes on film 3 is in, so it waits on the client; film 5 has both, so it waits on him to post");
  assert.deepEqual([data.to_rate, data.decisions, data.needs_you, data.unread], [1, 1, 1, []], "to rate is today's picks, not everything waiting");
  assert.deepEqual(data.tracks.map((t) => t.name), ["Footage", "Make", "Check", "Bring to you", "Post"]);
});

test("one part that can't be read is named, and the rest still loads", async () => {
  const db = fakeSupabase(tables()), from = db.from.bind(db), quiet = console.error;
  setSupabase({ ...db, from: (t) => { if (t === "workspace_requests") throw new Error("down"); return from(t); } });
  console.error = () => {};
  try {
    const r = await get(await as("kyron@toj.test", "admin"));
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.unread, ["requests"]);
    assert.equal(r.data.rooms.length, 2);
  } finally { console.error = quiet; }
});

// ── The page ────────────────────────────────────────────────────────────
test("the page: words are never read as code, and nothing loads from another site", () => {
  for (const f of ["studio.js", "studio-bar.js", "slate.js"]) assert.doesNotMatch(read("public/admin/" + f), /innerHTML|insertAdjacentHTML|document\.write/, f);
  assert.match(read("public/admin/agents.html"), /noindex, nofollow/);
  for (const f of ["agents.html", "slate.html", "workspace.html", "studio.css", "studio-page.css", "room.css"]) assert.doesNotMatch(read("public/admin/" + f), /fonts\.(googleapis|gstatic)\.com/, f + " uses the Studio's own type");
  assert.ok(fs.existsSync(path.join(__dirname, "..", "public/admin/fonts/OFL.txt")), "the typeface's licence ships with it");
});

test("the rest of the admin wears the same look and the same bar", () => {
  for (const f of ["studio-agents", "hooks-agents", "diagnostic-agents", "performance-agents", "command-center", "intake-crm"]) {
    const html = read(`public/admin/${f}.html`), at = (x) => html.indexOf(x);
    assert.ok(at("/admin/studio.css") > 0 && at("/admin/desk.css") > at("/admin/studio.css"), f + " loads studio.css, then desk.css");
    assert.ok(at("</style>") < at("/admin/desk.css"), f + ": the shared look comes after the page's own styles");
    assert.match(html, /<body class="desk/); assert.match(html, /<header id="bar"/); assert.match(html, /\/admin\/desk\.js/);
    assert.match(html, /^<!DOCTYPE html>/i, f + " isn't read in quirks mode");
    assert.doesNotMatch(html, /fonts\.(googleapis|gstatic)\.com/, f + " uses the Studio's own type");
  }
});

test("the Rate number shows even when the pieces themselves didn't load", () => {
  const js = read("public/admin/studio.js");
  assert.match(js, /function toRate\(\) \{ return H\.slate \? H\.to_rate : Slate\.count\("rate"\); \}/);
  assert.match(js, /if \(H\.slate\) Slate\.load\(\)/);
});

test("marking a whole folder takes a second press that says what it means", () => {
  const js = read("public/admin/slate.js");
  assert.match(js, /if \(armed !== o\[0\]\) \{ armed = o\[0\]; say\.textContent = MEANS\[o\[0\]\];/);
  assert.match(js, /Press again to confirm: every athlete in all /);
});

test("a partner's room never draws Kyron's bar: only the server's word for owner does", () => {
  const room = read("public/admin/workspace.html");
  assert.equal(room.match(/studioBar\(\)/g).length, 2, "defined once, called once");
  assert.match(room, /if \(r\.data\.owner\) studioBar\(\);/);
  assert.match(room, /<header id="bar" hidden><\/header>/);
});
