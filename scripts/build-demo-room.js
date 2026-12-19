// Builds public/admin/demo-room.json: the demo room a prospect opens at /demo
// on the rooms address (or /room?demo=1). A made-up club, made-up people and
// made-up numbers, run through the real room API on the in-memory fake
// database, so the demo shows exactly what a partner sees. The page moves
// every date by the days since built_on, so the demo always looks current.
// No real partner, person or number goes in here: the repo is public.
//
//   node scripts/build-demo-room.js

const fs = require("fs");
const path = require("path");
const express = require("express");
const session = require("express-session");
const { setSupabase } = require("../utils/supabase");
const { fakeSupabase } = require("../tests/helpers/fake-supabase");
const W = require("../utils/workspaces");
const router = require("../routes/workspaces");

const SLUG = "riverbend";
const OWNER = "owner@demo.test", LEAD = "director@riverbend.test", SOCIAL = "social@riverbend.test", BOARD = "board@riverbend.test";

const now = new Date();
const today = now.toISOString().slice(0, 10);
const day = (n) => W.addDays(today, n);
const at = (n, hour = 15) => new Date(Date.parse(day(n) + "T00:00:00Z") + hour * 3600 * 1000).toISOString();

const KIT = {
  summary: "Eight weeks to fill six spring teams: a free skills day in week 4 brings families in, and registration closes at the end of week 8.",
  checklist: [
    { step: "Book the field for the skills day", who: "You", week: 1 },
    { step: "Approve the flyer and the first three posts", who: "You", week: 1 },
    { step: "Set up the registration form and the reminder emails", who: "Kyron", week: 1 },
    { step: "Drop flyers at the two schools", who: "Coach Lee", week: 2 },
    { step: "Send the skills-day reminder to everyone who signed up", who: "Kyron", week: 4 },
    { step: "Count teams and decide on a seventh", who: "You", week: 6 },
  ],
  calendar: [
    { week: 1, focus: "Announce", pieces: [{ channel: "Instagram", what: "Spring is coming: registration opens", draft: "Spring flag football is back. Registration is open for ages 8 to 14." }, { channel: "Newsletter", what: "Spring dates and the free skills day" }] },
    { week: 2, focus: "Show the coaches", pieces: [{ channel: "Instagram", what: "Meet the coaches", draft: "Our coaches, in their own words." }] },
    { week: 3, focus: "Skills day push", pieces: [{ channel: "Instagram", what: "Skills day: what to bring" }, { channel: "Flyer", what: "Skills day flyer at both schools" }] },
    { week: 4, focus: "Skills day", pieces: [{ channel: "Instagram", what: "Skills day recap (coaches and families only)" }] },
    { week: 5, focus: "Families talk", pieces: [{ channel: "Newsletter", what: "What parents said about last season" }] },
    { week: 6, focus: "Teams filling", pieces: [{ channel: "Instagram", what: "Spots left, by age group" }] },
    { week: 7, focus: "Last call", pieces: [{ channel: "Instagram", what: "One week left to register" }] },
    { week: 8, focus: "Close", pieces: [{ channel: "Newsletter", what: "Registration closes Friday" }] },
  ],
};
const APPROVED = day(-17);

function seed() {
  const kitId = "kit-demo-2";
  const fromKit = W.tasksFromKit(KIT, APPROVED).map((t, i) => {
    // Everything due before today is done, but for one step a day late.
    const late = t.kit_ref === "checklist:3";
    const done = t.due < today && !late;
    const doneAt = done ? new Date(Date.parse(t.due + "T20:00:00Z")).toISOString() : null;
    return { id: "task-k" + i, workspace: SLUG, ...t, status: done ? "done" : "open", source: "kit", kit_id: kitId, created_by: OWNER, created_at: at(-17, 14), updated_at: doneAt || at(-17, 14), done_by: done ? (t.side === "toj" ? OWNER : LEAD) : null, done_at: doneAt };
  });
  const manual = [
    { id: "task-m1", workspace: SLUG, title: "Order 20 practice flags for the skills day", detail: "Same kind as last fall.", side: "partner", owner_name: "Equipment", due: day(5), status: "open", source: "manual", created_by: LEAD, created_at: at(-6), updated_at: at(-6) },
    { id: "task-m2", workspace: SLUG, title: "Photo release form for the skills day", detail: "One form per family, signed at check-in.", side: "toj", owner_name: null, due: day(3), status: "open", source: "manual", created_by: OWNER, created_at: at(-4), updated_at: at(-4) },
  ];
  const requests = [
    { id: "req-1", workspace: SLUG, title: "Can the skills day move to a Saturday?", detail: "Sunday clashes with two church leagues.", status: "answered", raised_by: LEAD, raised_at: at(-5, 13), answered_by: OWNER, answered_at: at(-5, 17), updated_at: at(-5, 17) },
    { id: "req-2", workspace: SLUG, title: "Can the flyer list our new sponsor?", detail: "A local pizza place is covering the printing.", status: "open", raised_by: SOCIAL, raised_at: at(-1, 16), updated_at: at(-1, 16) },
  ];
  const updates = [
    { id: "u1", workspace: SLUG, kind: "event", body: "Approved the kit, version 2. Its steps are on the plan board.", author: OWNER, created_at: at(-17, 14) },
    { id: "u2", workspace: SLUG, kind: "note", body: "Welcome in. Everything for the spring push lives here: the plan, the posts, and anything you need from me.", author: OWNER, created_at: at(-17, 15) },
    { id: "u3", workspace: SLUG, kind: "event", body: "Asked: “Can the skills day move to a Saturday?”", request_id: "req-1", author: LEAD, created_at: at(-5, 13) },
    { id: "u4", workspace: SLUG, kind: "comment", body: "Yes. The field is free Saturday the same week. I moved the reminder and the flyer to match.", request_id: "req-1", author: OWNER, created_at: at(-5, 17) },
    { id: "u5", workspace: SLUG, kind: "comment", body: "Field confirmed for 10 to 1.", task_id: "task-k0", author: LEAD, created_at: at(-14, 11) },
    { id: "u6", workspace: SLUG, kind: "event", body: "Updated Registrations: 21 of 72.", author: LEAD, created_at: at(-8, 18) },
    { id: "u7", workspace: SLUG, kind: "note", body: "Coaches post went up. Best one so far: 3 families asked about the 10U team in the comments.", author: SOCIAL, created_at: at(-3, 19) },
    { id: "u8", workspace: SLUG, kind: "event", body: "Asked: “Can the flyer list our new sponsor?”", request_id: "req-2", author: SOCIAL, created_at: at(-1, 16) },
    { id: "u9", workspace: SLUG, kind: "event", body: "Updated Registrations: 38 of 72.", author: LEAD, created_at: at(0, 9) },
  ];
  const numbers = [
    { id: "n1", workspace: SLUG, label: "Registrations", value: 21, goal: 72, retired: false, entered_by: LEAD, created_at: at(-8, 18) },
    { id: "n2", workspace: SLUG, label: "Skills day RSVPs", value: 52, goal: 80, retired: false, entered_by: SOCIAL, created_at: at(-2, 12) },
    { id: "n3", workspace: SLUG, label: "Newsletter sign-ups", value: 140, goal: null, retired: false, entered_by: SOCIAL, created_at: at(-4, 10) },
    { id: "n4", workspace: SLUG, label: "Registrations", value: 38, goal: 72, retired: false, entered_by: LEAD, created_at: at(0, 9) },
  ];
  return fakeSupabase({
    workspaces: [{ slug: SLUG, name: "Riverbend Flag Club", kind: "partner", feeds: [], status: "active", agents_on: false, emails_on: true, theme: { brand: "toj", accent: "#c89848", headline: "Six spring teams by week 8" }, created_at: at(-20) }],
    workspace_members: [
      { id: "dm1", workspace: SLUG, email: LEAD, name: "Dana (club director)", role: "lead", status: "active", emails: "weekly", joined_at: at(-19) },
      { id: "dm2", workspace: SLUG, email: SOCIAL, name: "Sam (social)", role: "member", status: "active", emails: "weekly", joined_at: at(-18) },
      { id: "dm3", workspace: SLUG, email: BOARD, name: "Club board", role: "viewer", status: "active", emails: "off", joined_at: at(-18) },
    ],
    workspace_invites: [],
    workspace_intakes: [{ id: "intake-demo", workspace: SLUG, status: "submitted", saved_by: LEAD, saved_at: at(-19), submitted_at: at(-19), answers: {
      campaign: "Spring kickoff", goal: "Fill six teams (72 players) by the end of week 8", audience: "Families in the Riverbend area with players 8 to 14",
      offer: "A free skills day in week 4, then spring registration", dates: "Skills day in week 4. Registration closes at the end of week 8.", budget: "$400: printing and one boosted post",
      channels: "Instagram, the club newsletter, flyers at two schools", assets: "Last season's photos of coaches and parents", voice: "Friendly and plain. No hype.",
      rules: "No player names or faces in anything we post.", team: "Dana decides. Sam posts. Coach Lee handles the schools.", minors: "yes", links: "", notes: "",
    } }],
    workspace_kits: [
      { id: "kit-demo-1", workspace: SLUG, version: 1, intake_id: "intake-demo", kit: { ...KIT, summary: "First draft." }, issues: [], status: "replaced", requested_by: OWNER, created_at: at(-18) },
      { id: kitId, workspace: SLUG, version: 2, intake_id: "intake-demo", kit: KIT, issues: [], status: "approved", requested_by: OWNER, approved_by: OWNER, approved_at: at(-17, 14), created_at: at(-17, 12) },
    ],
    workspace_runs: [],
    workspace_tasks: fromKit.concat(manual),
    workspace_requests: requests,
    workspace_updates: updates,
    workspace_numbers: numbers,
    cos_queue: [],
    cos_shares: [],
    cos_decisions: [],
    users: [{ email: OWNER, hash: "x", role: "admin" }, { email: LEAD, hash: "x", role: "creator" }],
  });
}

async function main() {
  process.env.ADMIN_EMAILS = OWNER;
  delete process.env.COS_DECIDERS;
  delete process.env.WORKSPACE_EMAILS;
  const db = seed();
  setSupabase(db);
  const app = express();
  app.use(express.json());
  app.use(session({ secret: "demo-build", resave: false, saveUninitialized: false }));
  app.post("/__demo/session", (req, res) => { req.session.userEmail = LEAD; req.session.userRole = "creator"; res.json({ ok: true }); });
  app.use("/api/workspaces", router);
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const s = await fetch(base + "/__demo/session", { method: "POST" });
  const cookie = (s.headers.get("set-cookie") || "").split(";")[0];
  const get = {};
  async function grab(p) {
    const r = await fetch(base + "/api/workspaces" + p, { headers: { Cookie: cookie } });
    const d = await r.json().catch(() => ({}));
    get[p] = { s: r.status, d };
    return d;
  }
  try {
    await grab("/mine");
    for (const p of ["", "/tasks", "/requests", "/updates", "/intake", "/kit", "/members", "/queue", "/runs", "/feeds", "/numbers"]) await grab("/" + SLUG + p);
    const kit = get["/" + SLUG + "/kit"].d;
    for (const v of (kit && kit.versions) || []) if (v && v.id) await grab("/" + SLUG + "/kit/" + v.id);
    for (const t of (get["/" + SLUG + "/tasks"].d.tasks || [])) await grab("/" + SLUG + "/updates?task=" + encodeURIComponent(t.id));
    for (const r of (get["/" + SLUG + "/requests"].d.requests || [])) await grab("/" + SLUG + "/updates?request=" + encodeURIComponent(r.id));
  } finally {
    server.close();
    setSupabase(null);
  }
  // The label lists name every feed the app has; the demo has none, so they go.
  if (get["/mine"].d) get["/mine"].d.feeds = {};
  if (get["/" + SLUG + "/feeds"].d) get["/" + SLUG + "/feeds"].d.labels = {};
  const bad = Object.entries(get).filter(([, v]) => v.s !== 200).map(([p, v]) => p + " " + v.s);
  const out = { note: "Demo room: a made-up club, people and numbers. Built by scripts/build-demo-room.js.", built_on: today, get };
  const file = path.join(__dirname, "..", "public", "admin", "demo-room.json");
  fs.writeFileSync(file, JSON.stringify(out) + "\n");
  console.log("wrote", path.relative(process.cwd(), file), Object.keys(get).length, "answers", bad.length ? "(not 200: " + bad.join(", ") + ")" : "");
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { seed, SLUG };
