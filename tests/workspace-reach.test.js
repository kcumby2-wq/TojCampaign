// Campaign rooms reaching people (migration 055): the campaign's numbers on
// Home, the room and personal email switches, sign-in links by email, the
// "Kyron answered" note, the Monday note, and the demo room's data.
// In-process on the fake Supabase. Made-up people and items only.
//
//   node --test tests/workspace-reach.test.js

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

process.env.ADMIN_EMAILS = "kyron@toj.test";
delete process.env.COS_DECIDERS;
delete process.env.WORKSPACE_EMAILS;
for (const k of ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SMTP_PORT", "EMAIL_FROM", "EMAIL_USER", "EMAIL_PASS"]) delete process.env[k];

const express = require("express");
const session = require("express-session");
const { setSupabase } = require("../utils/supabase");
const { fakeSupabase } = require("./helpers/fake-supabase");
const W = require("../utils/workspaces");
const M = require("../utils/workspace-mail");
const router = require("../routes/workspaces");

const KYRON = "kyron@toj.test", LEAD = "lead@partner.test", MEMBER = "member@partner.test", VIEW = "viewer@partner.test", STAFFISH = "crew@partner.test";
const ago = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();
const today = new Date().toISOString().slice(0, 10);

let server, base, db, mails;
async function call(method, path, body, cookie) {
  const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await r.json(); } catch { data = null; }
  return { status: r.status, data, cookie: (r.headers.get("set-cookie") || "").split(";")[0] };
}
const jar = {};
async function as(email) {
  if (jar[email]) return jar[email];
  const r = await call("POST", "/__test/session", { email, role: email === KYRON ? "admin" : "creator" });
  return (jar[email] = r.cookie);
}
function mailOn() {
  // Made-up settings: the sender is swapped below, so nothing leaves.
  Object.assign(process.env, { WORKSPACE_EMAILS: "on", SMTP_HOST: "smtp.example.test", SMTP_USER: "rooms@example.test", SMTP_PASS: "not-a-secret", EMAIL_FROM: "rooms@example.test" });
}
function mailOff() {
  for (const k of ["WORKSPACE_EMAILS", "SMTP_HOST", "SMTP_USER", "SMTP_PASS", "EMAIL_FROM"]) delete process.env[k];
}
const settle = async (n = 1) => { for (let i = 0; i < 40 && mails.length < n; i++) await new Promise((r) => setTimeout(r, 10)); await new Promise((r) => setTimeout(r, 20)); };

before(async () => {
  const app = express();
  app.use(express.json());
  app.use(session({ secret: "reach-test", resave: false, saveUninitialized: false }));
  app.post("/__test/session", (req, res) => { req.session.userEmail = req.body.email; req.session.userRole = req.body.role; res.json({ ok: true }); });
  app.use("/api/workspaces", router);
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server && server.close(); setSupabase(null); M._setSender(null); mailOff(); });
beforeEach(() => {
  mailOff();
  mails = [];
  M._setSender(async (m) => { mails.push(m); return { sent: true }; });
  router.notify = async () => ({ sent: 0 });
  const feed = (rows) => async () => ({ data: rows, error: null });
  db = fakeSupabase({
    workspaces: [
      { slug: "partner", name: "Partner Co", kind: "partner", feeds: [], status: "active", agents_on: false, emails_on: true },
      { slug: "retreats", name: "Retreat Camp", kind: "partner", feeds: ["stl_retreats"], status: "active", agents_on: false, emails_on: false },
      { slug: "closed", name: "Closed Camp", kind: "partner", feeds: [], status: "archived", agents_on: false, emails_on: true },
    ],
    workspace_members: [
      { id: "m1", workspace: "partner", email: LEAD, name: "Partner lead", role: "lead", status: "active", emails: "weekly", joined_at: ago(10) },
      { id: "m2", workspace: "partner", email: MEMBER, name: "Partner helper", role: "member", status: "active", emails: "weekly", joined_at: ago(10) },
      { id: "m3", workspace: "partner", email: VIEW, name: "Partner viewer", role: "viewer", status: "active", emails: "weekly", joined_at: ago(10) },
      { id: "m4", workspace: "retreats", email: LEAD, name: "Partner lead", role: "lead", status: "active", emails: "weekly", joined_at: ago(10) },
      { id: "m5", workspace: "partner", email: STAFFISH, name: "Crew", role: "member", status: "active", emails: "weekly", joined_at: ago(10) },
    ],
    workspace_invites: [], cos_queue: [], cos_shares: [], cos_decisions: [],
    workspace_intakes: [], workspace_kits: [], workspace_runs: [],
    workspace_tasks: [
      { id: "t1", workspace: "partner", title: "Send the team list", side: "partner", due: W.addDays(today, -2), status: "open", source: "manual", created_at: ago(30) },
      { id: "t2", workspace: "partner", title: "Book the photographer", side: "toj", due: W.addDays(today, 3), status: "open", source: "manual", created_at: ago(30) },
    ],
    workspace_requests: [{ id: "r1", workspace: "partner", title: "Can we add a second date?", status: "open", raised_by: MEMBER, raised_at: ago(5), updated_at: ago(5) }],
    workspace_updates: [], workspace_numbers: [], workspace_signin_links: [],
    users: [{ email: KYRON, hash: "x", role: "admin" }, { email: LEAD, hash: "x", role: "creator" }, { email: MEMBER, hash: "x", role: "creator" }, { email: STAFFISH, hash: "x", role: "staff" }],
  }, { unique: { workspace_signin_links: ["token_hash"] }, rpc: { workspace_feed_stl: feed({ retreats: [{ name: "Free retreat", city: "Springfield", date: W.addDays(today, 20), cap: 300, registered: 41 }, { name: "Past", city: "Shelby", date: W.addDays(today, -9), cap: 100, registered: 90 }], posts_live: 7, athletes: 3 }) } });
  setSupabase(db);
});

// ── The numbers, by hand ───────────────────────────────────────────────
test("numberInput reads what people type and refuses the rest", () => {
  assert.deepEqual(W.numberInput({ label: " Registrations ", value: "1,200", goal: "$1,500" }).value, { label: "Registrations", value: 1200, goal: 1500 });
  assert.equal(W.numberInput({ label: "", value: 3 }).error, "label_required");
  assert.equal(W.numberInput({ label: "Sales", value: "-1" }).error, "invalid_value");
  assert.equal(W.numberInput({ label: "Sales", value: "lots" }).error, "invalid_value");
  assert.equal(W.numberInput({ label: "Sales", value: 4, goal: "0" }).error, "invalid_goal");
  assert.equal(W.numberInput({ label: "Sales", value: 4, goal: "" }).value.goal, null);
});
test("latestNumbers keeps each number in the place it was first added", () => {
  const rows = [
    { label: "Registrations", value: 21, retired: false, created_at: ago(9) },
    { label: "Newsletter", value: 140, retired: false, created_at: ago(5) },
    { label: "Registrations", value: 38, retired: false, created_at: ago(1) },
  ];
  assert.deepEqual(W.latestNumbers(rows).map((n) => [n.label, n.value]), [["Registrations", 38], ["Newsletter", 140]]);
});
test("latestNumbers keeps the newest of each name and drops retired ones", () => {
  const rows = [
    { label: "Sales", value: 3, goal: 10, retired: false, created_at: ago(5) },
    { label: "sales", value: 6, goal: 10, retired: false, created_at: ago(1) },
    { label: "Sign-ups", value: 40, goal: null, retired: false, created_at: ago(3) },
    { label: "Sign-ups", value: null, goal: null, retired: true, created_at: ago(2) },
  ];
  assert.deepEqual(W.latestNumbers(rows).map((n) => [n.label, n.value, n.goal]), [["sales", 6, 10]]);
});
test("feedNumbers counts the next retreat and the next stops, never names", () => {
  const out = W.feedNumbers({
    stl_retreats: { retreats: [{ city: "Springfield", date: "2027-01-17", cap: 300, registered: 12 }], posts_live: 4 },
    pylon_events: [{ city: "Tampa", starts_on: "2026-11-01", required: 10, delivered: 8 }, { city: "Austin", starts_on: "2027-02-01", required: 10, delivered: 0 }],
    sm_bookings: { next_60_days: 5 },
  }, "2026-12-19");
  assert.deepEqual(out.map((n) => [n.label, n.value, n.goal]), [
    ["Registered for Springfield, Jan 17", 12, 300], ["Posts live", 4, null],
    ["Stops in the next 120 days", 1, null], ["Delivered, Tampa, Nov 1", 8, 10],
    ["Bookings in the next 60 days", 5, null],
  ]);
});

// ── The numbers, through the API ───────────────────────────────────────
test("members add and update numbers, the room sees them on Home, viewers can't", async () => {
  const a = await call("POST", "/api/workspaces/partner/numbers", { label: "Registrations", value: "21", goal: "72" }, await as(LEAD));
  assert.equal(a.status, 201);
  const b = await call("POST", "/api/workspaces/partner/numbers", { label: "registrations", value: "38" }, await as(MEMBER));
  assert.equal(b.status, 201);
  assert.equal(b.data.number.label, "Registrations", "same name, first spelling kept");
  assert.equal((await call("POST", "/api/workspaces/partner/numbers", { label: "Sales", value: 3 }, await as(VIEW))).status, 403);
  const o = await call("GET", "/api/workspaces/partner", undefined, await as(LEAD));
  assert.deepEqual(o.data.numbers.map((n) => [n.label, n.value, n.goal, n.source]), [["Registrations", 38, null, "typed"]]);
  assert.equal(o.data.me.emails, "weekly");
  const h = await call("GET", "/api/workspaces/partner/numbers", undefined, await as(LEAD));
  assert.equal(h.data.history.length, 2);
  assert.equal(h.data.history[1].by, "You");
  const { data: ups } = await db.from("workspace_updates").select("body").eq("workspace", "partner");
  assert.ok(ups.some((u) => u.body === "Updated Registrations: 38."));
});
test("a number comes off Home and keeps its history; eight at most", async () => {
  const c = await as(LEAD);
  await call("POST", "/api/workspaces/partner/numbers", { label: "Sales", value: 3 }, c);
  assert.equal((await call("POST", "/api/workspaces/partner/numbers/retire", { label: "sales" }, c)).status, 200);
  assert.equal((await call("POST", "/api/workspaces/partner/numbers/retire", { label: "sales" }, c)).status, 404);
  assert.deepEqual((await call("GET", "/api/workspaces/partner", undefined, c)).data.numbers, []);
  for (let i = 1; i <= 8; i++) assert.equal((await call("POST", "/api/workspaces/partner/numbers", { label: "N" + i, value: i }, c)).status, 201);
  assert.equal((await call("POST", "/api/workspaces/partner/numbers", { label: "N9", value: 9 }, c)).data.error, "too_many_numbers");
  assert.equal((await call("POST", "/api/workspaces/partner/numbers", { label: "N3", value: 30 }, c)).status, 201, "an update to one already there still works");
  assert.equal((await call("GET", "/api/workspaces/partner", undefined, c)).data.numbers.length, 4, "Home shows four");
});
test("a room with a feed shows the app's counts after its own", async () => {
  const c = await as(LEAD);
  await call("POST", "/api/workspaces/retreats/numbers", { label: "Waivers in", value: 30, goal: 41 }, c);
  const o = await call("GET", "/api/workspaces/retreats", undefined, c);
  assert.deepEqual(o.data.numbers.map((n) => [n.label, n.value, n.goal, n.source]), [
    ["Waivers in", 30, 41, "typed"],
    ["Registered for Springfield, " + new Date(W.addDays(today, 20) + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }), 41, 300, "app"],
    ["Posts live", 7, null, "app"],
  ]);
});

// ── Email switches ─────────────────────────────────────────────────────
test("only Kyron turns a room's emails on or off; each person can turn theirs off", async () => {
  assert.equal((await call("PATCH", "/api/workspaces/partner/emails", { on: false }, await as(LEAD))).status, 403);
  assert.equal((await call("PATCH", "/api/workspaces/partner/emails", { on: "yes" }, await as(KYRON))).status, 400);
  const r = await call("PATCH", "/api/workspaces/partner/emails", { on: false }, await as(KYRON));
  assert.deepEqual(r.data, { emails_on: false, ready: false });
  assert.equal((await call("GET", "/api/workspaces/partner", undefined, await as(KYRON))).data.workspace.emails_on, false);
  assert.equal((await call("PATCH", "/api/workspaces/partner/me/emails", { emails: "off" }, await as(KYRON))).status, 400);
  assert.equal((await call("PATCH", "/api/workspaces/partner/me/emails", { emails: "daily" }, await as(MEMBER))).status, 400);
  const me = await call("PATCH", "/api/workspaces/partner/me/emails", { emails: "off" }, await as(MEMBER));
  assert.deepEqual(me.data, { emails: "off" });
  assert.equal((await call("GET", "/api/workspaces/partner", undefined, await as(MEMBER))).data.me.emails, "off");
});

// ── "Kyron answered your request" ──────────────────────────────────────
test("Kyron's answer emails whoever raised it, once an hour, only when everything is on", async () => {
  const k = await as(KYRON);
  await call("POST", "/api/workspaces/partner/updates", { body: "Yes, a second date works.", request_id: "r1" }, k);
  await settle();
  assert.equal(mails.length, 0, "the feature is off");
  mailOn();
  await call("POST", "/api/workspaces/partner/updates", { body: "Saturday the 9th.", request_id: "r1" }, k);
  await settle();
  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0].to, MEMBER);
  assert.equal(mails[0].subject, "Partner Co: Kyron answered your request");
  assert.ok(!/second date|Saturday/.test(mails[0].text), "the words stay in the room");
  assert.match(mails[0].text, /\/room#partner/);
  await call("POST", "/api/workspaces/partner/updates", { body: "One more thing.", request_id: "r1" }, k);
  await settle(2);
  assert.equal(mails.length, 1, "one an hour");
  // A partner's own reply sends nothing.
  await db.from("workspace_requests").update({ answer_mailed_at: null }).eq("id", "r1");
  await call("POST", "/api/workspaces/partner/updates", { body: "Thanks.", request_id: "r1" }, await as(MEMBER));
  await settle(2);
  assert.equal(mails.length, 1);
  // Their emails off: nothing.
  await db.from("workspace_members").update({ emails: "off" }).eq("id", "m2");
  await call("POST", "/api/workspaces/partner/updates", { body: "Noted.", request_id: "r1" }, k);
  await settle(2);
  assert.equal(mails.length, 1);
});

// ── Sign-in links ──────────────────────────────────────────────────────
test("sign-in links: offered only when email works, same answer for anyone, single use", async () => {
  assert.deepEqual((await call("GET", "/api/workspaces/signin-link/available")).data, { on: false });
  assert.equal((await call("POST", "/api/workspaces/signin-link", { email: LEAD })).status, 200);
  await settle();
  assert.equal(mails.length, 0, "can't send: nothing goes, and the answer doesn't say so");
  mailOn();
  assert.deepEqual((await call("GET", "/api/workspaces/signin-link/available")).data, { on: true });
  assert.equal((await call("POST", "/api/workspaces/signin-link", { email: "nope" })).status, 400);
  for (const e of ["stranger@else.test", KYRON, STAFFISH]) assert.deepEqual((await call("POST", "/api/workspaces/signin-link", { email: e })).data, { ok: true });
  await settle();
  assert.equal(mails.length, 0, "strangers, Kyron and staff get nothing");
  await call("POST", "/api/workspaces/signin-link", { email: " Lead@Partner.test " });
  await settle();
  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0].to, LEAD);
  const token = /#signin-([A-Za-z0-9_-]+)/.exec(mails[0].text)[1];
  const { data: rows } = await db.from("workspace_signin_links").select("*");
  assert.equal(rows.length, 1);
  assert.ok(!JSON.stringify(rows).includes(token), "only the hash is kept");
  assert.equal((await call("POST", "/api/workspaces/signin", { token: token.slice(0, -2) + "xx" })).status, 400);
  const s = await call("POST", "/api/workspaces/signin", { token });
  assert.equal(s.status, 200);
  assert.equal(s.data.room, "partner");
  const mine = await call("GET", "/api/workspaces/mine", undefined, s.cookie);
  assert.equal(mine.status, 200);
  assert.deepEqual(mine.data.workspaces.map((w) => w.slug).sort(), ["partner", "retreats"]);
  assert.equal((await call("POST", "/api/workspaces/signin", { token })).status, 400, "works once");
});
test("sign-in links run out, stop at three an hour, and die with the membership", async () => {
  mailOn();
  for (let i = 0; i < 4; i++) await call("POST", "/api/workspaces/signin-link", { email: MEMBER });
  await settle(3);
  assert.equal(mails.length, 3, "three an hour");
  const tok = (m) => /#signin-([A-Za-z0-9_-]+)/.exec(m.text)[1];
  // An old link.
  const { data: rows } = await db.from("workspace_signin_links").select("*").eq("email", MEMBER);
  const first = rows.sort((a, b) => a.created_at.localeCompare(b.created_at))[0];
  const tokens = mails.map(tok);
  await db.from("workspace_signin_links").update({ expires_at: ago(1) }).eq("id", first.id);
  const results = [];
  for (const t of tokens) results.push((await call("POST", "/api/workspaces/signin", { token: t })).status);
  assert.equal(results.filter((s) => s === 400).length, 1, "the run-out one fails");
  // Removed from the room: a fresh link no longer signs in.
  mails = [];
  await db.from("workspace_signin_links").update({ created_at: ago(2) }).eq("email", MEMBER);
  await call("POST", "/api/workspaces/signin-link", { email: MEMBER });
  await settle();
  const t2 = tok(mails[0]);
  await db.from("workspace_members").update({ status: "removed" }).eq("id", "m2");
  assert.equal((await call("POST", "/api/workspaces/signin", { token: t2 })).status, 400);
});

// ── The Monday note ────────────────────────────────────────────────────
test("the Monday note: counts only, once a week, only to people with something waiting", async () => {
  mailOn();
  // The Monday on or after today, 9 or 10 AM Eastern, so t1 (due two days ago)
  // is overdue whatever day the tests run.
  const monday = new Date();
  monday.setUTCHours(14, 0, 0, 0);
  monday.setUTCDate(monday.getUTCDate() + ((8 - monday.getUTCDay()) % 7));
  const later = (minutes) => new Date(monday.getTime() + minutes * 60 * 1000);
  assert.equal(await M.mondayPass(later(24 * 60)), 0, "Tuesday: nothing");
  assert.equal(await M.mondayPass(later(5 * 60)), 0, "the afternoon: nothing");
  await db.from("workspace_members").update({ emails: "off" }).eq("id", "m2");
  const sent = await M.mondayPass(monday);
  assert.deepEqual(mails.map((m) => m.to).sort(), [LEAD, STAFFISH].sort(), "not the viewer, not someone who turned it off, not a room with emails off");
  assert.equal(sent, 2);
  assert.match(mails[0].text, /1 task on your side \(1 overdue\)/);
  assert.ok(!mails[0].text.includes("team list"), "no task words");
  assert.equal(await M.mondayPass(later(30)), 0, "once a week");
  // Nothing waiting: nothing sent.
  mails = [];
  await db.from("workspace_tasks").update({ status: "done" }).eq("id", "t1");
  await db.from("workspace_members").update({ last_digest_at: null }).eq("workspace", "partner");
  assert.equal(await M.mondayPass(monday), 0);
});

// ── The demo room ──────────────────────────────────────────────────────
test("the demo room is built from made-up data and holds every answer the page reads", () => {
  const demo = require("../public/admin/demo-room.json");
  assert.match(demo.built_on, /^\d{4}-\d{2}-\d{2}$/);
  const slug = "riverbend";
  for (const p of ["/mine", "/" + slug, "/" + slug + "/tasks", "/" + slug + "/requests", "/" + slug + "/updates", "/" + slug + "/kit", "/" + slug + "/members", "/" + slug + "/intake", "/" + slug + "/reviews", "/" + slug + "/shoots", "/" + slug + "/board", "/" + slug + "/learn"]) assert.equal(demo.get[p] && demo.get[p].s, 200, p);
  const text = JSON.stringify(demo);
  assert.ok(!/@(?!riverbend\.test|demo\.test)[a-z0-9.-]+\.[a-z]{2,}/i.test(text), "only made-up addresses");
  for (const real of ["Pylon", "Sky", "Little Elm", "TXHS", "Subject", "Hooks", "Raise 365", "Optimum"]) assert.ok(!text.includes(real), "no real partner: " + real);
  for (const w of ["elite", "guaranteed", "next-level", "premier", "unlock"]) assert.ok(!text.toLowerCase().includes(w), "no banned word: " + w);
  const over = demo.get["/" + slug].d;
  assert.equal(over.role, "lead");
  assert.ok(over.numbers.length >= 2);
});
