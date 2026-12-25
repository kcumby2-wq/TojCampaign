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
  // The Studio (059): coaches on camera, no players. No video files in a demo.
  const vid = (n) => "d0000000-0000-4000-8000-00000000000" + n, shoot = (n) => "d1000000-0000-4000-8000-00000000000" + n, card = (n) => "d2000000-0000-4000-8000-00000000000" + n;
  const review = (n, extra) => ({ id: vid(n), workspace: SLUG, caption: null, set_name: "Coaches' night", saved_to: "/Riverbend/Coaches night", version: 1, replaces: null, object_key: "rooms/riverbend/" + vid(n) + ".mp4", bytes: 9000000, consent_ok: true, status: "review", room_yes_by: null, room_yes_at: null, cleared_by: null, cleared_at: null, posted_at: null, posted_url: null, removed_at: null, created_by: OWNER, created_at: at(-1), updated_at: at(-1), ...extra });
  const reviews = [
    review(1, { title: "Meet the coaches: Coach Lee", caption: "Coach Lee on why every practice starts with footwork. Registration is open for ages 8 to 14.", status: "posted", room_yes_by: LEAD, room_yes_at: at(-8), cleared_by: OWNER, cleared_at: at(-8, 17), posted_at: at(-7, 22), created_at: at(-9), updated_at: at(-7, 22) }),
    review(2, { title: "Skills day: what to bring", caption: "Cleats, water, and the form your family signs at check-in.", status: "replaced", created_at: at(-4), updated_at: at(-2) }),
    review(3, { title: "Skills day: what to bring", caption: "Cleats, water, and the form your family signs at check-in.", version: 2, replaces: vid(2), created_at: at(-2), updated_at: at(-2) }),
    review(4, { title: "How flag pulling is taught", caption: "Hips first, then the hand. Two of our coaches show the drill.", created_at: at(-1), updated_at: at(-1) }),
    review(5, { title: "Coach Lee's warm-up, start to finish", caption: "Ten minutes, five moves, no equipment.", status: "approved", room_yes_by: SOCIAL, room_yes_at: at(0, 8), created_at: at(-3), updated_at: at(0, 8) }),
  ];
  const shootRow = (n, extra) => ({ id: shoot(n), workspace: SLUG, shot_on: null, notes: null, releases: "everyone", minors: "no", status: "sent", consent: "not_checked", clips: null, labeled: null, held: null, save_to: null, team_note: null, sent_by: LEAD, created_at: at(-1), updated_at: at(-1), ...extra });
  const shoots = [
    shootRow(1, { name: "Coaches' night", source_url: "https://www.dropbox.com/scl/fo/made-up-one", shot_on: day(-12), status: "delivered", consent: "cleared", clips: 46, labeled: 46, held: 0, save_to: "/Riverbend/Coaches night", team_note: "Four videos came out of this one. All in Review.", created_at: at(-11), updated_at: at(-1) }),
    shootRow(2, { name: "Field walk-through", source_url: "https://drive.google.com/drive/folders/made-up-two", shot_on: day(-3), notes: "The new field from both ends. Parents in the background of a few clips.", releases: "not_everyone", minors: "not_sure", status: "cutting", consent: "some_held", clips: 23, labeled: 23, held: 4, save_to: "/Riverbend/Field walk-through", team_note: "Four clips are held until those parents sign. The other 19 are being cut.", sent_by: SOCIAL, created_at: at(-3), updated_at: at(-1) }),
  ];
  const boardRow = (n, extra) => ({ id: card(n), workspace: SLUG, board: "Skills day", body: null, link_url: null, status: "open", created_by: OWNER, created_at: at(-10, 10 + n), updated_at: at(-5), ...extra });
  const board = [
    boardRow(1, { kind: "brief", title: "Show a parent what one Saturday here looks like", body: "Coaches, the field and the check-in table. No players on camera. One minute, no music, real sound." }),
    boardRow(2, { kind: "shot", title: "Wide of the field before anyone arrives", status: "done" }),
    boardRow(3, { kind: "shot", title: "Hands tying on a flag belt, close" }),
    boardRow(4, { kind: "shot", title: "Coach Lee setting cones, one long take" }),
    boardRow(5, { kind: "reference", title: "The quiet open: ten seconds with no talking", body: "Start on the sound of the field, then the first whistle.", created_by: SOCIAL }),
    boardRow(6, { kind: "idea", title: "End on the sign-up table, not a logo", created_by: LEAD }),
  ];
  let sn = 0;
  const said = (key, id, author, when, extra) => ({ id: "sn" + ++sn, workspace: SLUG, review_id: null, shoot_id: null, board_id: null, [key]: id, kind: "note", answer: null, body: null, at_second: null, author, created_at: when, ...extra });
  const studioNotes = [
    said("review_id", vid(1), LEAD, at(-8), { kind: "answer", answer: "approve" }),
    said("review_id", vid(1), OWNER, at(-8, 17), { kind: "answer", answer: "clear" }),
    said("review_id", vid(1), OWNER, at(-7, 22), { kind: "event", body: "Marked posted." }),
    said("review_id", vid(2), LEAD, at(-3, 9), { body: "Hold the water bottle shot one second longer.", at_second: 6 }),
    said("review_id", vid(2), LEAD, at(-3, 10), { kind: "answer", answer: "changes", body: "Say the form is signed at check-in, not before." }),
    said("review_id", vid(3), OWNER, at(-2), { kind: "event", body: "Added version 2." }),
    said("review_id", vid(3), OWNER, at(-2, 16), { body: "Both fixed. The form line is here now.", at_second: 11 }),
    said("review_id", vid(5), SOCIAL, at(0, 8), { kind: "answer", answer: "approve" }),
    said("shoot_id", shoot(2), OWNER, at(-1), { kind: "event", body: "Being cut. Some clips held for consent." }),
    said("board_id", card(5), OWNER, at(-6), { body: "Yes. Real sound carries it." }),
  ];
  const lessons = [{ workspace: SLUG, lesson: "write-your-standard", email: LEAD, body: "Feet set before the throw. Every coach teaches it the same way, and a parent can see it from the fence.", created_at: at(-6), updated_at: at(-6) }];
  return fakeSupabase({
    workspace_reviews: reviews, workspace_shoots: shoots, workspace_board_items: board, workspace_studio_notes: studioNotes, workspace_lessons: lessons,
    workspaces: [{ slug: SLUG, name: "Riverbend Flag Club", kind: "partner", feeds: [], status: "active", studio_on: true, agents_on: false, emails_on: true, theme: { brand: "toj", accent: "#c89848", headline: "Six spring teams by week 8" }, created_at: at(-20) }],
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
    for (const p of ["", "/tasks", "/requests", "/updates", "/intake", "/kit", "/members", "/queue", "/runs", "/feeds", "/numbers", "/reviews", "/shoots", "/board", "/learn"]) await grab("/" + SLUG + p);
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
