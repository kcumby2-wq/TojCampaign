// Campaign workspaces (routes/workspaces.js): each person sees only their own
// workspace, answers only what is shared with it, and Kyron sees every one.
// In-process on the fake Supabase. Made-up people and items only.
//
//   node --test tests/workspaces.test.js

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");

process.env.ADMIN_EMAILS = "kyron@toj.test";
delete process.env.COS_DECIDERS;

const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const { setSupabase } = require("../utils/supabase");
const { fakeSupabase } = require("./helpers/fake-supabase");
const W = require("../utils/workspaces");
const K = require("../utils/workspace-kit");
const router = require("../routes/workspaces");

const KYRON = "kyron@toj.test", LEAD = "lead@pylon.test", COACH = "coach@stl.test", VIEW = "viewer@stl.test", CLIENT = "owner@client.test", GONE = "gone@pylon.test";
const hash = (t) => crypto.createHash("sha256").update(t).digest("hex");
const ago = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();

let server, base, db, rpcCalls;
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
const item = (ask, extra = {}) => ({ ask, title: "Item " + ask, detail: "Why " + ask, action: "Do " + ask, area: "Company", sort: "decision", rank: 1, status: "waiting", chat_yes: false, minor: false, source_url: "https://claude.ai/artifact/private", item_created_at: ago(48), status_at: ago(48), synced_at: ago(2), synced_by: "night", ...extra });

before(async () => {
  const app = express();
  app.use(express.json());
  app.use(session({ secret: "workspaces-test", resave: false, saveUninitialized: false }));
  app.post("/__test/session", (req, res) => { req.session.userEmail = req.body.email; req.session.userRole = req.body.role; res.json({ ok: true }); });
  app.use("/api/workspaces", router);
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server && server.close(); setSupabase(null); K._setCaller(null); });
beforeEach(async () => {
  rpcCalls = [];
  const feed = (name, data) => () => { rpcCalls.push(name); return { data, error: null }; };
  db = fakeSupabase({
    workspaces: [
      { slug: "pylon", name: "Pylon", kind: "partner", feeds: ["pylon_events"], status: "active", agents_on: true },
      { slug: "skys", name: "Sky's the Limit", kind: "partner", feeds: ["stl_retreats"], status: "active", agents_on: true },
      { slug: "client", name: "A client", kind: "client", feeds: [], status: "paused" },
    ],
    workspace_members: [
      { id: "m1", workspace: "pylon", email: LEAD, name: "Pylon lead", role: "lead", status: "active", joined_at: ago(10) },
      { id: "m2", workspace: "skys", email: COACH, name: "Coach", role: "member", status: "active", joined_at: ago(10) },
      { id: "m3", workspace: "skys", email: VIEW, name: "Helper", role: "viewer", status: "active", joined_at: ago(10) },
      { id: "m4", workspace: "client", email: CLIENT, name: "Client lead", role: "lead", status: "active", joined_at: ago(10) },
      { id: "m5", workspace: "pylon", email: GONE, name: "Former", role: "member", status: "removed", joined_at: ago(100) },
    ],
    workspace_invites: [],
    cos_queue: [item("ASK-1"), item("ASK-2"), item("ASK-3", { title: "Kyron's private item" }), item("ASK-4", { chat_yes: true }), item("ASK-5", { pick: "Yes: two crew are enough", pick_answer: "yes" })],
    cos_shares: [
      { ask: "ASK-1", workspace: "pylon" },
      { ask: "ASK-4", workspace: "pylon" },
      { ask: "ASK-5", workspace: "pylon" },
      { ask: "ASK-2", workspace: "skys" },
    ],
    cos_decisions: [],
    workspace_intakes: [],
    workspace_kits: [],
    workspace_runs: [],
    users: [{ email: KYRON, hash: "x", role: "admin" }],
  }, { unique: { workspaces: ["slug"] }, rpc: { workspace_feed_pylon: feed("workspace_feed_pylon", [{ code: "TPA", city: "Tampa", required: 10, delivered: 4 }]), workspace_feed_stl: feed("workspace_feed_stl", { retreats: [], athletes: 14 }), workspace_feed_bookings: feed("workspace_feed_bookings", {}) } });
  setSupabase(db);
  K._setCaller(null);
});

// ── Who sees what ──────────────────────────────────────────────────────
test("each person lists only their own workspaces; Kyron lists every one", async () => {
  const mine = async (e) => (await call("GET", "/api/workspaces/mine", undefined, await as(e))).data.workspaces.map((w) => w.slug);
  assert.deepEqual(await mine(LEAD), ["pylon"]);
  assert.deepEqual(await mine(COACH), ["skys"]);
  assert.deepEqual(await mine(KYRON), ["client", "pylon", "skys"]);
  assert.deepEqual(await mine(CLIENT), [], "a paused workspace closes for its members");
  assert.deepEqual(await mine(GONE), [], "a removed member sees nothing");
  assert.deepEqual(await mine("stranger@x.test"), []);
  assert.equal((await call("GET", "/api/workspaces/mine")).status, 401);
});

test("another campaign's workspace doesn't exist for you: every route answers 404", async () => {
  const lead = await as(LEAD);
  for (const p of ["/api/workspaces/skys", "/api/workspaces/skys/queue", "/api/workspaces/skys/intake", "/api/workspaces/skys/kit", "/api/workspaces/skys/runs", "/api/workspaces/skys/feeds", "/api/workspaces/skys/members"]) {
    const r = await call("GET", p, undefined, lead);
    assert.equal(r.status, 404, p);
  }
  for (const [p, b] of [["/api/workspaces/skys/queue/ASK-2/decision", { decision: "yes" }], ["/api/workspaces/skys/kit/build", {}]]) {
    assert.equal((await call("POST", p, b, lead)).status, 404, p);
  }
  assert.equal((await call("PUT", "/api/workspaces/skys/intake", { answers: { campaign: "x" } }, lead)).status, 404);
  assert.equal(rpcCalls.length, 0, "no other workspace's data was even read");
});

test("the queue shows only what Kyron shared, without his links", async () => {
  const r = await call("GET", "/api/workspaces/pylon/queue", undefined, await as(LEAD));
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.items.map((x) => x.ask).sort(), ["ASK-1", "ASK-4", "ASK-5"]);
  assert.ok(r.data.items.every((x) => x.source_url === null && x.chat_url === null));
  assert.ok(!JSON.stringify(r.data).includes("Kyron's private item"));
  // Kyron sees the same workspace with his links.
  const k = await call("GET", "/api/workspaces/pylon/queue", undefined, await as(KYRON));
  assert.ok(k.data.items.find((x) => x.ask === "ASK-4").chat_url);
});

test("a member answers shared items only; Kyron's open answer stands", async () => {
  const lead = await as(LEAD);
  const yes = await call("POST", "/api/workspaces/pylon/queue/ASK-1/decision", { decision: "yes", note: "Go ahead" }, lead);
  assert.equal(yes.status, 201);
  assert.equal(yes.data.decision.by, "You");
  assert.equal(db.tables.cos_decisions[0].decided_by, LEAD);
  // Not shared with Pylon: not found, even though the item exists.
  assert.equal((await call("POST", "/api/workspaces/pylon/queue/ASK-3/decision", { decision: "yes" }, lead)).status, 404);
  assert.equal((await call("POST", "/api/workspaces/pylon/queue/ASK-2/decision", { decision: "yes" }, lead)).status, 404);
  // An item under the hard rules: recorded, and it still needs Kyron.
  const chat = await call("POST", "/api/workspaces/pylon/queue/ASK-4/decision", { decision: "yes" }, lead);
  assert.equal(chat.data.needs_kyron, true);
  // Kyron answers ASK-1 over the lead's answer; the lead can't answer over Kyron's.
  const k = await call("POST", "/api/workspaces/pylon/queue/ASK-1/decision", { decision: "park", until: require("../utils/cos-queue").addDays(require("../utils/cos-queue").etDate(), 7) }, await as(KYRON));
  assert.equal(k.status, 201);
  const again = await call("POST", "/api/workspaces/pylon/queue/ASK-1/decision", { decision: "no" }, lead);
  assert.equal(again.status, 409);
  assert.equal(again.data.error, "kyron_answered");
  // Who answered shows as a name, never an email.
  const q = await call("GET", "/api/workspaces/pylon/queue", undefined, lead);
  const one = q.data.items.find((x) => x.ask === "ASK-1");
  assert.equal(one.pending.by, "Kyron");
  assert.ok(!JSON.stringify(q.data).includes(KYRON));
  // Claude's pick as the answer.
  const pick = await call("POST", "/api/workspaces/pylon/queue/ASK-5/decision", { pick: true }, lead);
  assert.equal(pick.status, 201);
  assert.equal(pick.data.decision.note, "Went with Claude's pick: Yes: two crew are enough");
});

test("a viewer reads only; nobody takes back someone else's answer", async () => {
  const viewer = await as(VIEW);
  assert.equal((await call("GET", "/api/workspaces/skys/queue", undefined, viewer)).status, 200);
  assert.equal((await call("POST", "/api/workspaces/skys/queue/ASK-2/decision", { decision: "yes" }, viewer)).data.error, "viewer_only");
  assert.equal((await call("PUT", "/api/workspaces/skys/intake", { answers: { campaign: "x" } }, viewer)).status, 403);
  assert.equal((await call("POST", "/api/workspaces/skys/kit/build", {}, viewer)).status, 403);
  await call("POST", "/api/workspaces/skys/queue/ASK-2/decision", { decision: "yes" }, await as(KYRON));
  const r = await call("POST", "/api/workspaces/skys/queue/ASK-2/withdraw", {}, await as(COACH));
  assert.equal(r.status, 403);
  assert.equal(r.data.error, "not_your_answer");
});

test("members see each other's names, not emails; only Kyron sees invites", async () => {
  const r = await call("GET", "/api/workspaces/skys/members", undefined, await as(COACH));
  assert.deepEqual(r.data.members.map((m) => [m.name, m.email]), [["Coach", COACH], ["Helper", null]]);
  assert.deepEqual(r.data.invites, []);
  const k = await call("GET", "/api/workspaces/pylon/members", undefined, await as(KYRON));
  assert.ok(k.data.members.some((m) => m.email === GONE && m.status === "removed"));
});

test("only Kyron makes workspaces, invites people, shares items and approves kits", async () => {
  const lead = await as(LEAD);
  for (const [m, p, b] of [["POST", "/api/workspaces", { slug: "new", name: "New" }], ["POST", "/api/workspaces/pylon/invites", { email: "x@y.test" }], ["POST", "/api/workspaces/pylon/shares", { asks: ["ASK-3"] }], ["PATCH", "/api/workspaces/pylon", { name: "Mine now" }], ["PATCH", "/api/workspaces/pylon/members/m1", { role: "viewer" }], ["GET", "/api/workspaces/shares"]]) {
    const r = await call(m, p, b, lead);
    assert.equal(r.status, 403, m + " " + p);
  }
  const kyron = await as(KYRON);
  const share = await call("POST", "/api/workspaces/pylon/shares", { asks: ["ASK-3", "ASK-99"] }, kyron);
  assert.deepEqual(share.data.shared, ["ASK-3"]);
  assert.deepEqual(share.data.missing, ["ASK-99"]);
  assert.ok((await call("GET", "/api/workspaces/pylon/queue", undefined, lead)).data.items.some((x) => x.ask === "ASK-3"));
  await call("DELETE", "/api/workspaces/pylon/shares/ASK-3", undefined, kyron);
  assert.ok(!(await call("GET", "/api/workspaces/pylon/queue", undefined, lead)).data.items.some((x) => x.ask === "ASK-3"));
  const made = await call("POST", "/api/workspaces", { slug: "toj", name: "TOJ companies", kind: "owner", feeds: ["pylon_events", "stl_retreats", "sm_bookings"] }, kyron);
  assert.equal(made.status, 201);
  assert.equal((await call("POST", "/api/workspaces", { slug: "toj", name: "Again" }, kyron)).status, 409);
  assert.equal((await call("POST", "/api/workspaces", { slug: "Bad Slug", name: "x" }, kyron)).data.error, "invalid_slug");
  assert.equal((await call("POST", "/api/workspaces", { slug: "zz", name: "x", feeds: ["everything"] }, kyron)).data.error, "invalid_feeds");
});

// ── Joining ────────────────────────────────────────────────────────────
test("an invite link adds one person once, with a password of their own", async () => {
  const kyron = await as(KYRON);
  const inv = await call("POST", "/api/workspaces/pylon/invites", { email: "New.Person@Pylon.test", name: "New", role: "member" }, kyron);
  assert.equal(inv.status, 201);
  assert.match(inv.data.path, /^\/admin\/join\.html#/);
  assert.equal(db.tables.workspace_invites[0].email, "new.person@pylon.test");
  assert.ok(!JSON.stringify(db.tables.workspace_invites).includes(inv.data.token), "only the hash is kept");
  const info = await call("GET", "/api/workspaces/join/" + inv.data.token);
  assert.deepEqual([info.data.workspace, info.data.role, info.data.has_account], ["Pylon", "member", false]);
  assert.equal((await call("POST", "/api/workspaces/join", { token: inv.data.token, password: "short" })).data.error, "password_too_short");
  const join = await call("POST", "/api/workspaces/join", { token: inv.data.token, password: "a long enough password" });
  assert.equal(join.status, 200);
  assert.equal(join.data.joined, "pylon");
  const mine = await call("GET", "/api/workspaces/mine", undefined, join.cookie);
  assert.deepEqual(mine.data.workspaces.map((w) => w.slug), ["pylon"]);
  assert.equal(db.tables.users.find((u) => u.email === "new.person@pylon.test").role, "creator", "never staff");
  // The link works once.
  assert.equal((await call("POST", "/api/workspaces/join", { token: inv.data.token, password: "a long enough password" })).status, 404);
});

test("someone who signed up with the invited email first can't use the link without that password", async () => {
  db.tables.users.push({ email: "taken@pylon.test", hash: await bcrypt.hash("squatter's password", 4), role: "creator" });
  const inv = await call("POST", "/api/workspaces/pylon/invites", { email: "taken@pylon.test" }, await as(KYRON));
  const r = await call("POST", "/api/workspaces/join", { token: inv.data.token, password: "a guess at it" });
  assert.equal(r.status, 401);
  assert.equal(db.tables.workspace_members.filter((m) => m.email === "taken@pylon.test").length, 0);
});

test("a revoked, expired or made-up link opens nothing", async () => {
  db.tables.workspace_invites.push({ id: "i1", workspace: "pylon", email: "a@b.test", role: "member", token_hash: hash("expired-token-expired-token-expired"), expires_at: ago(1) });
  db.tables.workspace_invites.push({ id: "i2", workspace: "pylon", email: "c@d.test", role: "member", token_hash: hash("revoked-token-revoked-token-revoked"), expires_at: ago(-24), revoked_at: ago(1) });
  for (const t of ["expired-token-expired-token-expired", "revoked-token-revoked-token-revoked", "made-up-token-made-up-token-made-up"]) {
    assert.equal((await call("GET", "/api/workspaces/join/" + t)).status, 404);
    assert.equal((await call("POST", "/api/workspaces/join", { token: t, password: "a long enough password" })).status, 404);
  }
});

// ── Intake and the kit agent ───────────────────────────────────────────
const ANSWERS = { campaign: "Tampa Speed Strike", goal: "24 teams by Jan 20", audience: "7v7 club directors in Florida", offer: "Speed Strike, $500 a team", minors: "yes", team: "Call me at 813-555-0100 or lead@pylon.test" };

test("the intake keeps no contact details and needs the four answers before the agent runs", async () => {
  const lead = await as(LEAD);
  const saved = await call("PUT", "/api/workspaces/pylon/intake", { answers: { campaign: "Tampa Speed Strike", team: ANSWERS.team } }, lead);
  assert.equal(saved.status, 200);
  assert.equal(saved.data.answers.team, "Call me at [contact removed] or [contact removed]");
  assert.deepEqual(saved.data.missing, ["goal", "audience", "offer"]);
  assert.equal((await call("POST", "/api/workspaces/pylon/intake/submit", {}, lead)).data.error, "intake_incomplete");
  assert.equal((await call("PUT", "/api/workspaces/pylon/intake", { answers: { minors: "maybe" } }, lead)).data.error, "invalid_choice");
  assert.equal((await call("PUT", "/api/workspaces/pylon/intake", { answers: { goal: "x".repeat(601) } }, lead)).data.error, "too_long");
  await call("PUT", "/api/workspaces/pylon/intake", { answers: ANSWERS }, lead);
  assert.equal((await call("POST", "/api/workspaces/pylon/intake/submit", {}, lead)).status, 200);
  const it = await call("GET", "/api/workspaces/pylon/intake", undefined, lead);
  assert.equal(it.data.status, "submitted");
  assert.equal(it.data.fields.length, W.INTAKE.length);
});

const KIT = {
  summary: "A four-week push for the Tampa Speed Strike.",
  goal: "24 teams by Jan 20",
  audience: "Club directors",
  offer: "Speed Strike, $500 a team",
  message: { headline: "Your club's next stop: Tampa", points: ["Two days of games", "Film of every team"] },
  channels: [{ name: "Instagram", why: "Directors follow it", cadence: "3 a week" }],
  calendar: [{ week: 1, focus: "Announce", pieces: [{ channel: "Instagram", what: "Announcement", draft: "Tampa, Jan 30. Register your team." }] }],
  checklist: [{ step: "Get a parent's OK before any athlete film", who: "You", week: 1 }],
  assets: ["Last season's film"],
  kpis: [{ name: "Teams registered", target: "24", how: "Registration list" }],
  agents: [{ name: "Content drafts", does: "Drafts three posts a week", approval: "You approve before posting" }],
  risks: ["Late registrations"],
  questions: ["Hotel block?"],
};

test("the kit agent builds a draft from the intake and the workspace's own counts; Kyron approves it", async () => {
  const lead = await as(LEAD);
  await call("PUT", "/api/workspaces/pylon/intake", { answers: ANSWERS }, lead);
  await call("POST", "/api/workspaces/pylon/intake/submit", {}, lead);
  const seen = [];
  K._setCaller(async ({ system, prompt }) => {
    seen.push({ system, prompt });
    return JSON.stringify({ ...KIT, summary: KIT.summary + " This elite event is guaranteed to sell out." });
  });
  const r = await call("POST", "/api/workspaces/pylon/kit/build", {}, lead);
  assert.equal(r.status, 202);
  await Promise.all([...router._jobs]);
  // The model saw the intake without contacts, and only Pylon's counts.
  assert.ok(!seen[0].prompt.includes("813-555-0100") && !seen[0].prompt.includes("lead@pylon.test"));
  assert.ok(seen[0].prompt.includes("Tampa") && seen[0].prompt.includes("pylon_events"));
  assert.deepEqual(rpcCalls, ["workspace_feed_pylon"]);
  assert.match(seen[0].system, /involves athletes under 18/);
  assert.match(seen[0].system, /Never name TOJ/);
  const kit = await call("GET", "/api/workspaces/pylon/kit", undefined, lead);
  assert.equal(kit.data.kit.version, 1);
  assert.equal(kit.data.kit.status, "draft");
  const kinds = kit.data.kit.issues.map((i) => i.kind).sort();
  assert.deepEqual(kinds, ["banned_word", "promise"]);
  const runs = await call("GET", "/api/workspaces/pylon/runs", undefined, lead);
  assert.equal(runs.data.runs[0].status, "done");
  assert.equal(runs.data.runs[0].by, "You");
  // The lead can't approve; Kyron can.
  assert.equal((await call("POST", "/api/workspaces/pylon/kit/" + kit.data.kit.id + "/approve", {}, lead)).status, 403);
  assert.equal((await call("POST", "/api/workspaces/pylon/kit/" + kit.data.kit.id + "/approve", {}, await as(KYRON))).status, 200);
  // Another workspace can't open this kit, even by its id.
  assert.equal((await call("GET", "/api/workspaces/skys/kit/" + kit.data.kit.id, undefined, await as(COACH))).status, 404);
  // One section again: a new draft; the approved kit stays current.
  K._setCaller(async () => JSON.stringify({ calendar: [{ week: 1, focus: "Announce sooner", pieces: [] }, { week: 2, focus: "Reminders", pieces: [] }] }));
  assert.equal((await call("POST", "/api/workspaces/pylon/kit/section", { section: "calendar", ask: "Start a week sooner" }, lead)).status, 202);
  await Promise.all([...router._jobs]);
  const after2 = await call("GET", "/api/workspaces/pylon/kit", undefined, lead);
  assert.equal(after2.data.kit.status, "approved");
  assert.equal(after2.data.newer_draft.version, 2);
  const v2 = await call("GET", "/api/workspaces/pylon/kit/" + after2.data.newer_draft.id, undefined, lead);
  assert.equal(v2.data.kit.kit.calendar[0].focus, "Announce sooner");
  assert.equal(v2.data.kit.kit.summary, KIT.summary + " This elite event is guaranteed to sell out.", "the other sections stay");
  assert.equal((await call("POST", "/api/workspaces/pylon/kit/section", { section: "everything" }, lead)).data.error, "invalid_section");
});

test("the agent needs a submitted intake, one run at a time, and a daily limit", async () => {
  const lead = await as(LEAD);
  K._setCaller(async () => JSON.stringify(KIT));
  assert.equal((await call("POST", "/api/workspaces/pylon/kit/build", {}, lead)).data.error, "intake_not_submitted");
  await call("PUT", "/api/workspaces/pylon/intake", { answers: ANSWERS }, lead);
  await call("POST", "/api/workspaces/pylon/intake/submit", {}, lead);
  db.tables.workspace_runs.push({ id: "r0", workspace: "pylon", kind: "kit", status: "running", started_at: ago(0.1) });
  assert.equal((await call("POST", "/api/workspaces/pylon/kit/build", {}, lead)).data.error, "run_in_progress");
  db.tables.workspace_runs[0].status = "done";
  for (let i = 1; i < W.RUNS_PER_DAY; i++) db.tables.workspace_runs.push({ id: "r" + i, workspace: "pylon", kind: "kit", status: "done", started_at: ago(1) });
  const r = await call("POST", "/api/workspaces/pylon/kit/build", {}, lead);
  assert.equal(r.status, 429);
  // Another workspace's runs don't count against Pylon, and Pylon's against it.
  assert.equal(db.tables.workspace_runs.filter((x) => x.workspace === "skys").length, 0);
});

test("a run that fails says so and leaves no kit", async () => {
  const lead = await as(LEAD);
  await call("PUT", "/api/workspaces/pylon/intake", { answers: ANSWERS }, lead);
  await call("POST", "/api/workspaces/pylon/intake/submit", {}, lead);
  K._setCaller(async () => "not json at all");
  await call("POST", "/api/workspaces/pylon/kit/build", {}, lead);
  await Promise.all([...router._jobs]);
  const runs = await call("GET", "/api/workspaces/pylon/runs", undefined, lead);
  assert.equal(runs.data.runs[0].status, "failed");
  assert.equal(runs.data.runs[0].note, "The agent's answer couldn't be read. Run it again.");
  assert.equal(db.tables.workspace_kits.length, 0);
});

test("a workspace's feeds are its own: Pylon reads Pylon's stops, Sky's the Limit its retreats", async () => {
  const p = await call("GET", "/api/workspaces/pylon/feeds", undefined, await as(LEAD));
  assert.deepEqual(Object.keys(p.data.feeds), ["pylon_events"]);
  const s = await call("GET", "/api/workspaces/skys/feeds", undefined, await as(COACH));
  assert.deepEqual(Object.keys(s.data.feeds), ["stl_retreats"]);
  assert.deepEqual(rpcCalls, ["workspace_feed_pylon", "workspace_feed_stl"]);
});

test("the overview counts what's waiting on the workspace", async () => {
  const r = await call("GET", "/api/workspaces/pylon", undefined, await as(LEAD));
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.queue, { open: 3, waiting_on_you: 3 });
  assert.equal(r.data.role, "lead");
  assert.equal(r.data.can_act, true);
  assert.equal(r.data.owner, false);
  assert.deepEqual(r.data.intake.missing, W.REQUIRED);
});

test("the kit check finds banned words, promises and removed contacts", () => {
  const kit = K.normalize({ summary: "An elite camp.", message: { headline: "Guaranteed exposure", points: [] }, risks: ["Email coach@x.test"] });
  assert.equal(kit.risks[0], "Email [contact removed]");
  const kinds = K.check(kit).map((i) => i.where + ":" + i.kind);
  assert.ok(kinds.includes("summary:banned_word"));
  assert.ok(kinds.includes("message.headline:promise") || kinds.includes("message.headline:banned_word"));
  assert.ok(kinds.includes("risks[0]:contact_removed"));
});
