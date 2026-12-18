// Campaign rooms (phase 1, migration 053): the plan board both sides work
// from, requests to Kyron, the room's history, and the agents switch.
// In-process on the fake Supabase. Made-up people and items only.
//
//   node --test tests/workspace-rooms.test.js

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

process.env.ADMIN_EMAILS = "kyron@toj.test";
delete process.env.COS_DECIDERS;

const express = require("express");
const session = require("express-session");
const { setSupabase } = require("../utils/supabase");
const { fakeSupabase } = require("./helpers/fake-supabase");
const W = require("../utils/workspaces");
const K = require("../utils/workspace-kit");
const router = require("../routes/workspaces");

const KYRON = "kyron@toj.test", LEAD = "lead@partner.test", MEMBER = "member@partner.test", VIEW = "viewer@partner.test", COACH = "coach@other.test";
const ago = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();

let server, base, db, pushes;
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
const KIT = {
  summary: "A four-week push.",
  checklist: [
    { step: "Confirm the two crew for the stop", who: "Kyron", week: 1 },
    { step: "Send the team list", who: "You", week: 1 },
    { step: "Pick the recap photos", who: "Coach", week: 2 },
  ],
  calendar: [{ week: 1, focus: "Announce", pieces: [{ channel: "Instagram", what: "Launch post", draft: "Registration is open." }] }],
};

before(async () => {
  const app = express();
  app.use(express.json());
  app.use(session({ secret: "rooms-test", resave: false, saveUninitialized: false }));
  app.post("/__test/session", (req, res) => { req.session.userEmail = req.body.email; req.session.userRole = req.body.role; res.json({ ok: true }); });
  app.use("/api/workspaces", router);
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server && server.close(); setSupabase(null); K._setCaller(null); });
beforeEach(() => {
  pushes = [];
  router.notify = async (emails, payload) => { pushes.push({ emails, payload }); return { sent: emails.length }; };
  db = fakeSupabase({
    workspaces: [
      { slug: "partner", name: "Partner Co", kind: "partner", feeds: [], status: "active", agents_on: false, agents_note: "Waiting on their written OK" },
      { slug: "other", name: "Other Camp", kind: "partner", feeds: [], status: "active", agents_on: false },
    ],
    workspace_members: [
      { id: "m1", workspace: "partner", email: LEAD, name: "Partner lead", role: "lead", status: "active", joined_at: ago(10) },
      { id: "m2", workspace: "partner", email: MEMBER, name: "Partner helper", role: "member", status: "active", joined_at: ago(10) },
      { id: "m3", workspace: "partner", email: VIEW, name: "Partner viewer", role: "viewer", status: "active", joined_at: ago(10) },
      { id: "m4", workspace: "other", email: COACH, name: "Coach", role: "lead", status: "active", joined_at: ago(10) },
    ],
    workspace_invites: [],
    cos_queue: [],
    cos_shares: [],
    cos_decisions: [],
    workspace_intakes: [{ id: "i1", workspace: "partner", answers: { campaign: "Spring push", goal: "20 teams", audience: "Club directors", offer: "A stop" }, status: "submitted", saved_at: ago(5), submitted_at: ago(5) }],
    workspace_kits: [
      { id: "k1", workspace: "partner", version: 1, kit: KIT, issues: [], status: "draft", created_at: ago(3) },
      { id: "k2", workspace: "partner", version: 2, kit: { checklist: [{ step: "Book the venue", who: "You", week: 1 }], calendar: [] }, issues: [], status: "draft", created_at: ago(2) },
    ],
    workspace_runs: [],
    workspace_tasks: [],
    workspace_requests: [],
    workspace_updates: [],
    users: [{ email: KYRON, hash: "x", role: "admin" }],
  });
  setSupabase(db);
  K._setCaller(async () => JSON.stringify(KIT));
});

// ── The plan board ─────────────────────────────────────────────────────
test("both sides add tasks to one plan; the text keeps no contacts and the dates are real", async () => {
  const lead = await as(LEAD), kyron = await as(KYRON);
  const a = await call("POST", "/api/workspaces/partner/tasks", { title: "Send the roster to coach@x.test or 813-555-0100", side: "partner", owner_name: "Coach", due: "2026-12-20" }, lead);
  assert.equal(a.status, 201);
  assert.equal(a.data.task.title, "Send the roster to [contact removed] or [contact removed]");
  const b = await call("POST", "/api/workspaces/partner/tasks", { title: "Confirm the crew", side: "toj" }, kyron);
  assert.equal(b.status, 201);
  assert.equal((await call("POST", "/api/workspaces/partner/tasks", { title: "x", due: "2026-02-30" }, lead)).data.error, "invalid_due");
  assert.equal((await call("POST", "/api/workspaces/partner/tasks", { title: " " }, lead)).data.error, "title_required");
  assert.equal((await call("POST", "/api/workspaces/partner/tasks", { title: "x", side: "nobody" }, lead)).data.error, "invalid_side");
  const list = await call("GET", "/api/workspaces/partner/tasks", undefined, lead);
  assert.equal(list.data.tasks.length, 2);
  const kyronTask = list.data.tasks.find((t) => t.side === "toj");
  assert.equal(kyronTask.by, "Kyron", "the room sees a name, never an email");
  assert.ok(!JSON.stringify(list.data).includes(KYRON) && !JSON.stringify(list.data).includes(LEAD));
  // The history says what happened, in names.
  const up = await call("GET", "/api/workspaces/partner/updates", undefined, lead);
  assert.equal(up.data.updates.length, 2);
  assert.ok(up.data.updates.every((u) => u.kind === "event" && /^Added a task/.test(u.body)));
});

test("another room's plan doesn't exist for you, and a viewer only reads", async () => {
  const lead = await as(LEAD);
  const t = await call("POST", "/api/workspaces/partner/tasks", { title: "Ours" }, lead);
  const coach = await as(COACH);
  assert.equal((await call("GET", "/api/workspaces/partner/tasks", undefined, coach)).status, 404);
  assert.equal((await call("PATCH", "/api/workspaces/partner/tasks/" + t.data.task.id, { status: "done" }, coach)).status, 404);
  assert.equal((await call("PATCH", "/api/workspaces/other/tasks/" + t.data.task.id, { status: "done" }, coach)).status, 404, "a task id from another room is not found");
  assert.equal((await call("POST", "/api/workspaces/other/updates", { body: "Hi", task_id: t.data.task.id }, coach)).status, 404, "nor can it be commented on");
  const view = await as(VIEW);
  assert.equal((await call("GET", "/api/workspaces/partner/tasks", undefined, view)).status, 200);
  assert.equal((await call("POST", "/api/workspaces/partner/tasks", { title: "x" }, view)).status, 403);
  assert.equal((await call("PATCH", "/api/workspaces/partner/tasks/" + t.data.task.id, { status: "done" }, view)).status, 403);
  assert.equal((await call("POST", "/api/workspaces/partner/updates", { body: "Hi" }, view)).status, 403);
});

test("anyone acting can mark a task done or reopen it; only Kyron or whoever added it drops it", async () => {
  const lead = await as(LEAD), member = await as(MEMBER), kyron = await as(KYRON);
  const t = (await call("POST", "/api/workspaces/partner/tasks", { title: "Pick the photos" }, lead)).data.task;
  const done = await call("PATCH", "/api/workspaces/partner/tasks/" + t.id, { status: "done" }, member);
  assert.equal(done.data.task.status, "done");
  assert.ok(done.data.task.done_at);
  assert.equal((await call("PATCH", "/api/workspaces/partner/tasks/" + t.id, { status: "open" }, member)).data.task.status, "open");
  assert.equal((await call("PATCH", "/api/workspaces/partner/tasks/" + t.id, { status: "dropped" }, member)).data.error, "not_your_task");
  assert.equal((await call("PATCH", "/api/workspaces/partner/tasks/" + t.id, { status: "dropped" }, lead)).data.task.status, "dropped");
  assert.equal((await call("PATCH", "/api/workspaces/partner/tasks/" + t.id, { status: "open" }, kyron)).data.task.status, "open");
  assert.equal((await call("PATCH", "/api/workspaces/partner/tasks/" + t.id, { status: "deleted" }, kyron)).data.error, "invalid_status");
  assert.equal(db.tables.workspace_tasks.length, 1, "nothing is deleted");
  const events = (await call("GET", "/api/workspaces/partner/updates", undefined, lead)).data.updates.map((u) => u.body.split(":")[0]);
  assert.deepEqual(events.sort(), ["Added a task", "Dropped", "Marked done", "Reopened", "Reopened"].sort());
});

test("approving a kit puts its checklist and posts on the plan once; a newer kit replaces the old kit's open tasks", async () => {
  const kyron = await as(KYRON), lead = await as(LEAD);
  const a = await call("POST", "/api/workspaces/partner/kit/k1/approve", {}, kyron);
  assert.equal(a.status, 200);
  assert.equal(a.data.tasks_added, 4);
  let tasks = (await call("GET", "/api/workspaces/partner/tasks", undefined, lead)).data.tasks;
  assert.deepEqual(tasks.map((t) => [t.title, t.side, t.owner_name]).sort(), [
    ["Confirm the two crew for the stop", "toj", "Kyron"],
    ["Instagram: Launch post", "partner", null],
    ["Pick the recap photos", "partner", "Coach"],
    ["Send the team list", "partner", null],
  ].sort());
  assert.ok(tasks.every((t) => t.source === "kit" && t.due));
  // Approving the same kit again adds nothing.
  db.tables.workspace_kits.find((k) => k.id === "k1").status = "draft";
  assert.equal((await call("POST", "/api/workspaces/partner/kit/k1/approve", {}, kyron)).data.tasks_added, 0);
  // Someone finishes one; then a newer kit is approved.
  const sent = tasks.find((t) => t.title === "Send the team list");
  await call("PATCH", "/api/workspaces/partner/tasks/" + sent.id, { status: "done" }, lead);
  const mine = (await call("POST", "/api/workspaces/partner/tasks", { title: "Added by hand" }, lead)).data.task;
  const b = await call("POST", "/api/workspaces/partner/kit/k2/approve", {}, kyron);
  assert.equal(b.data.tasks_added, 1);
  assert.equal(b.data.tasks_dropped, 3);
  tasks = (await call("GET", "/api/workspaces/partner/tasks", undefined, lead)).data.tasks;
  assert.equal(tasks.find((t) => t.id === sent.id).status, "done", "done work stays done");
  assert.equal(tasks.find((t) => t.id === mine.id).status, "open", "tasks added by hand stay");
  assert.equal(tasks.filter((t) => t.status === "dropped").length, 3);
  assert.ok(tasks.filter((t) => t.status === "dropped").every((t) => t.note === "Replaced by kit v2"));
  assert.equal(tasks.find((t) => t.status === "open" && t.source === "kit").title, "Book the venue");
});

// ── Requests ───────────────────────────────────────────────────────────
test("a request reaches Kyron with a phone notification that carries a count, not its words", async () => {
  const lead = await as(LEAD), kyron = await as(KYRON);
  const r = await call("POST", "/api/workspaces/partner/requests", { title: "Can we move the stop to Saturday?", detail: "Call me at 813-555-0100" }, lead);
  assert.equal(r.status, 201);
  assert.equal(r.data.request.detail, "Call me at [contact removed]");
  await new Promise((x) => setTimeout(x, 20));
  assert.equal(pushes.length, 1);
  assert.deepEqual(pushes[0].emails, [KYRON]);
  const words = JSON.stringify(pushes[0].payload);
  assert.ok(!words.includes("Saturday") && !words.includes("Partner"), "no words and no room name in the notification");
  assert.match(pushes[0].payload.body, /^1 request/);
  // It shows on Kyron's Action Queue page, with the room's name.
  const all = await call("GET", "/api/workspaces/requests", undefined, kyron);
  assert.equal(all.status, 200);
  assert.equal(all.data.open, 1);
  assert.equal(all.data.requests[0].workspace_name, "Partner Co");
  assert.equal(all.data.requests[0].by, "Partner lead");
  assert.equal((await call("GET", "/api/workspaces/requests", undefined, lead)).status, 403, "only Kyron sees every room's requests");
  // Kyron's own request in a room sends him nothing.
  await call("POST", "/api/workspaces/partner/requests", { title: "Note to self" }, kyron);
  await new Promise((x) => setTimeout(x, 20));
  assert.equal(pushes.length, 1);
});

test("Kyron's reply answers a request, the room's reply puts it back with him, and either side closes it", async () => {
  const lead = await as(LEAD), kyron = await as(KYRON);
  const id = (await call("POST", "/api/workspaces/partner/requests", { title: "Need the logo files" }, lead)).data.request.id;
  assert.equal((await call("POST", "/api/workspaces/partner/updates", { body: "Sent to your folder.", request_id: id }, kyron)).status, 201);
  let list = (await call("GET", "/api/workspaces/partner/requests", undefined, lead)).data.requests;
  assert.equal(list[0].status, "answered");
  await call("POST", "/api/workspaces/partner/updates", { body: "The dark one too, please.", request_id: id }, lead);
  list = (await call("GET", "/api/workspaces/partner/requests", undefined, lead)).data.requests;
  assert.equal(list[0].status, "open");
  const thread = (await call("GET", "/api/workspaces/partner/updates?request=" + id, undefined, lead)).data.updates;
  assert.deepEqual(thread.filter((u) => u.kind === "comment").map((u) => u.by), ["Kyron", "You"]);
  assert.equal((await call("PATCH", "/api/workspaces/partner/requests/" + id, { status: "closed" }, lead)).data.request.status, "closed");
  // A reply on a closed request doesn't reopen it by itself.
  await call("POST", "/api/workspaces/partner/updates", { body: "Thanks", request_id: id }, kyron);
  assert.equal(db.tables.workspace_requests[0].status, "closed");
  assert.equal((await call("PATCH", "/api/workspaces/partner/requests/" + id, { status: "open" }, kyron)).data.request.status, "open");
  assert.equal((await call("PATCH", "/api/workspaces/partner/requests/" + id, { status: "answered" }, kyron)).data.error, "invalid_status");
  // Another room can't see it or touch it.
  const coach = await as(COACH);
  assert.equal((await call("PATCH", "/api/workspaces/other/requests/" + id, { status: "closed" }, coach)).status, 404);
  assert.equal((await call("GET", "/api/workspaces/other/updates?request=" + id, undefined, coach)).data.updates.length, 0);
});

// ── The agents switch ──────────────────────────────────────────────────
test("no agent runs in a room until Kyron switches it on; the room never sees his reason", async () => {
  const lead = await as(LEAD), kyron = await as(KYRON);
  assert.equal((await call("POST", "/api/workspaces/partner/kit/build", {}, lead)).data.error, "agents_off");
  assert.equal((await call("POST", "/api/workspaces/partner/kit/section", { section: "calendar" }, lead)).data.error, "agents_off");
  assert.equal(db.tables.workspace_runs.length, 0);
  // Only Kyron flips it.
  assert.equal((await call("PATCH", "/api/workspaces/partner/agents", { on: true }, lead)).status, 403);
  assert.equal((await call("PATCH", "/api/workspaces/partner/agents", { on: "yes" }, kyron)).data.error, "invalid_switch");
  const on = await call("PATCH", "/api/workspaces/partner/agents", { on: true, note: "Written OK on file" }, kyron);
  assert.equal(on.status, 200);
  assert.equal(on.data.workspace.agents_on, true);
  assert.equal(db.tables.workspaces[0].agents_changed_by, KYRON);
  const seen = await call("GET", "/api/workspaces/partner", undefined, lead);
  assert.equal(seen.data.workspace.agents_on, true);
  assert.equal(seen.data.workspace.agents_note, null, "the reason is Kyron's");
  assert.equal((await call("GET", "/api/workspaces/partner", undefined, kyron)).data.workspace.agents_note, "Written OK on file");
  const ev = (await call("GET", "/api/workspaces/partner/updates", undefined, lead)).data.updates;
  assert.equal(ev[0].body, "Turned the agents on in this room.");
  assert.equal((await call("POST", "/api/workspaces/partner/kit/build", {}, lead)).status, 202);
  await Promise.all([...router._jobs]);
  // Off again: nothing new starts.
  await call("PATCH", "/api/workspaces/partner/agents", { on: false }, kyron);
  assert.equal((await call("POST", "/api/workspaces/partner/kit/build", {}, lead)).data.error, "agents_off");
  // The other room's switch is its own.
  assert.equal(db.tables.workspaces[1].agents_on, false);
});

test("the overview counts the plan and the requests from where you sit", async () => {
  const lead = await as(LEAD), kyron = await as(KYRON);
  await call("POST", "/api/workspaces/partner/tasks", { title: "Late one", due: "2020-01-01" }, lead);
  await call("POST", "/api/workspaces/partner/tasks", { title: "Ours", side: "toj" }, kyron);
  await call("POST", "/api/workspaces/partner/requests", { title: "A question" }, lead);
  const o = (await call("GET", "/api/workspaces/partner", undefined, lead)).data;
  assert.equal(o.rooms, true);
  assert.deepEqual(o.tasks, { partner: 1, toj: 1, overdue: 1 });
  assert.deepEqual(o.requests, { open: 1, answered: 0 });
});

test("before migration 053 the room still opens, and the agents run as before", async () => {
  // A database without the new tables or the switch column.
  const old = fakeSupabase({
    workspaces: [{ slug: "partner", name: "Partner Co", kind: "partner", feeds: [], status: "active" }],
    workspace_members: [{ id: "m1", workspace: "partner", email: LEAD, name: "Partner lead", role: "lead", status: "active", joined_at: ago(10) }],
    cos_shares: [], workspace_intakes: [], workspace_kits: [], workspace_runs: [],
  });
  const from = old.from;
  old.from = (name) => {
    if (["workspace_tasks", "workspace_requests", "workspace_updates"].includes(name)) {
      const q = from(name);
      q.run = () => ({ data: null, error: { code: "42P01", message: `relation "public.${name}" does not exist` } });
      return q;
    }
    const q = from(name);
    if (name === "workspaces") {
      const sel = q.select.bind(q);
      q.select = (cols) => { if (/agents_on/.test(cols || "")) q.run = () => ({ data: null, error: { code: "42703", message: "column workspaces.agents_on does not exist" } }); return sel(cols); };
    }
    return q;
  };
  setSupabase(old);
  const lead = await as(LEAD);
  const o = await call("GET", "/api/workspaces/partner", undefined, lead);
  assert.equal(o.status, 200);
  assert.equal(o.data.rooms, false);
  assert.equal(o.data.workspace.agents_on, true);
  assert.equal((await call("GET", "/api/workspaces/partner/tasks", undefined, lead)).data.error, "workspaces_not_set_up");
});

test("the rules for tasks, requests and notes", () => {
  assert.deepEqual(W.taskInput({ title: "x", status: "done" }), { error: "invalid_status" }, "a new task starts open");
  assert.deepEqual(W.taskInput({ due: "" }, { partial: true }), { value: { due: null } });
  assert.equal(W.requestInput({ title: "y".repeat(300) }).value.title.length, 160);
  assert.deepEqual(W.noteInput({ body: "a", task_id: "t", request_id: "r" }), { error: "one_thread_only" });
  assert.deepEqual(W.noteInput({ body: "   " }), { error: "note_required" });
  const t = W.tasksFromKit({ checklist: [{ step: "Ask TOJ agents to draft", who: "TOJ agents", week: 3 }, { step: "" }], calendar: [{ week: 2, pieces: [{ what: "Reminder" }] }] }, "2026-12-14");
  assert.deepEqual(t.map((x) => [x.kit_ref, x.side, x.due]), [["checklist:0", "toj", "2027-01-03"], ["calendar:0:0", "partner", "2026-12-27"]]);
});

// ── The room's look (054) and its home ─────────────────────────────────
test("the look's rules: a light accent, an https reel, and Pylon rooms keep the campaign's name", () => {
  assert.deepEqual(W.themeInput({}).value, { brand: "campaign" });
  assert.deepEqual(W.themeInput({ brand: "toj", accent: "#C89848", headline: " Spring push  call 813-555-0100 ", reel_url: "https://cdn.example.test/cut.mp4" }).value,
    { brand: "toj", accent: "#c89848", headline: "Spring push call [contact removed]", reel_url: "https://cdn.example.test/cut.mp4" });
  assert.equal(W.themeInput({ brand: "loud" }).error, "invalid_brand");
  assert.equal(W.themeInput({ accent: "gold" }).error, "invalid_accent");
  assert.equal(W.themeInput({ accent: "#102030" }).error, "accent_too_dark");
  assert.equal(W.themeInput({ reel_url: "http://example.test/cut.mp4" }).error, "invalid_reel");
  assert.equal(W.themeInput({ reel_url: "https://user:pw@example.test/x" }).error, "invalid_reel");
  assert.equal(W.themeInput({ reel_url: "javascript:alert(1)" }).error, "invalid_reel");
  assert.equal(W.themeInput({ brand: "toj" }, { feeds: ["pylon_events"] }).error, "pylon_campaign_name_only");
  assert.deepEqual(W.viewTheme({ brand: "x", accent: "red", reel_url: "http://a" }), { brand: "campaign", accent: null, headline: null, reel_url: null });
});

test("only Kyron sets a room's look, and everyone in the room sees it", async () => {
  const lead = await as(LEAD), kyron = await as(KYRON);
  assert.equal((await call("PATCH", "/api/workspaces/partner/theme", { brand: "toj" }, lead)).status, 403);
  const r = await call("PATCH", "/api/workspaces/partner/theme", { brand: "toj", accent: "#E0B452", headline: "Spring push. One room." }, kyron);
  assert.equal(r.status, 200);
  assert.equal(r.data.workspace.theme.brand, "toj");
  const seen = (await call("GET", "/api/workspaces/partner", undefined, lead)).data.workspace.theme;
  assert.deepEqual(seen, { brand: "toj", accent: "#e0b452", headline: "Spring push. One room.", reel_url: null });
  // A room that shows Pylon stops can't carry the TOJ name.
  db.tables.workspaces[1].feeds = ["pylon_events"];
  assert.equal((await call("PATCH", "/api/workspaces/other/theme", { brand: "toj" }, kyron)).data.error, "pylon_campaign_name_only");
  assert.equal((await call("PATCH", "/api/workspaces/other/theme", { brand: "campaign", accent: "#7FB2E5" }, kyron)).status, 200);
});

test("the room's home: this week's tasks, the numbers, and the kit's drops with how each stands", async () => {
  const lead = await as(LEAD), kyron = await as(KYRON);
  await call("POST", "/api/workspaces/partner/kit/k1/approve", {}, kyron);
  const tasks = (await call("GET", "/api/workspaces/partner/tasks", undefined, lead)).data.tasks;
  const launch = tasks.find((t) => t.title === "Instagram: Launch post");
  await call("PATCH", "/api/workspaces/partner/tasks/" + launch.id, { status: "done" }, lead);
  const o = (await call("GET", "/api/workspaces/partner", undefined, lead)).data;
  assert.equal(o.home.campaign, "Spring push");
  assert.equal(o.home.done, 1);
  assert.equal(o.home.total, 4);
  assert.deepEqual(o.home.week.map((t) => t.title).sort(), ["Confirm the two crew for the stop", "Send the team list"], "the open tasks due within 7 days");
  assert.ok(o.home.week.every((t) => t.title && t.side && !("id" in t)));
  assert.equal(o.home.week_no, 1);
  assert.equal(o.home.weeks, 1);
  assert.deepEqual(o.home.drops, [{ week: 1, what: "Launch post", channel: "Instagram", status: "done" }]);
  assert.ok(o.home.days_to_next >= 0 && o.home.days_to_next <= 7);
});

test("before migration 054 the room still opens with the default look", async () => {
  const old = fakeSupabase({
    workspaces: [{ slug: "partner", name: "Partner Co", kind: "partner", feeds: [], status: "active", agents_on: true }],
    workspace_members: [{ id: "m1", workspace: "partner", email: LEAD, name: "Partner lead", role: "lead", status: "active", joined_at: ago(10) }],
    cos_shares: [], workspace_intakes: [], workspace_kits: [], workspace_runs: [], workspace_tasks: [], workspace_requests: [], workspace_updates: [],
  });
  const from = old.from;
  old.from = (name) => {
    const q = from(name);
    if (name === "workspaces") {
      const sel = q.select.bind(q);
      q.select = (cols) => { if (/theme/.test(cols || "")) q.run = () => ({ data: null, error: { code: "42703", message: "column workspaces.theme does not exist" } }); return sel(cols); };
      const upd = q.update.bind(q);
      q.update = (v) => { if (v && "theme" in v) q.run = () => ({ data: null, error: { code: "42703", message: "column workspaces.theme does not exist" } }); return upd(v); };
    }
    return q;
  };
  setSupabase(old);
  const lead = await as(LEAD), kyron = await as(KYRON);
  const o = await call("GET", "/api/workspaces/partner", undefined, lead);
  assert.equal(o.status, 200);
  assert.equal(o.data.workspace.agents_on, true, "053's switch still reads");
  assert.deepEqual(o.data.workspace.theme, { brand: "campaign", accent: null, headline: null, reel_url: null });
  assert.equal((await call("PATCH", "/api/workspaces/partner/theme", { brand: "toj" }, kyron)).data.error, "theme_not_set_up");
});
