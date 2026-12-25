// Campaign workspaces API (migration 052, utils/workspaces.js,
// docs/workspaces.md). Each person sees only the workspaces they are on;
// Kyron (staff) sees and manages every one.
//
// Anyone with an invite link:
//   GET  /api/workspaces/join/:token          what the invite is for
//   POST /api/workspaces/join                 { token, password, name? }: set a
//                                             password (or sign in) and join
// Signed in:
//   GET  /api/workspaces/mine                 the workspaces you can open
// A member of the workspace (or Kyron):
//   GET  /api/workspaces/:ws                  the workspace at a glance
//   GET  /api/workspaces/:ws/queue            the Action Queue items shared with it
//   POST /api/workspaces/:ws/queue/:ask/decision   { decision, note?, until? }
//   POST /api/workspaces/:ws/queue/:ask/withdraw   take back your own answer
//   GET  /api/workspaces/:ws/intake           the intake: its questions and answers
//   PUT  /api/workspaces/:ws/intake           { answers }: save
//   POST /api/workspaces/:ws/intake/submit    hand it to the kit agent
//   GET  /api/workspaces/:ws/kit              the current kit and its versions
//   GET  /api/workspaces/:ws/kit/:id          one version
//   POST /api/workspaces/:ws/kit/build        the kit agent builds a kit (202)
//   POST /api/workspaces/:ws/kit/section      { section, ask }: redo one section
//   GET  /api/workspaces/:ws/runs             the agents' runs here
//   GET  /api/workspaces/:ws/feeds            its events, retreats or bookings
//   GET  /api/workspaces/:ws/members          who is on it
// Kyron only:
//   POST   /api/workspaces                    { slug, name, kind, feeds }
//   PATCH  /api/workspaces/:ws                { name?, kind?, feeds?, status? }
//   POST   /api/workspaces/:ws/invites        { email, name?, role }: a one-time link
//   POST   /api/workspaces/:ws/invites/:id/renew
//   DELETE /api/workspaces/:ws/invites/:id
//   PATCH  /api/workspaces/:ws/members/:id    { role?, status? }
//   GET    /api/workspaces/shares             every share, for the Action Queue page
//   POST   /api/workspaces/:ws/shares         { asks }: share items with it
//   DELETE /api/workspaces/:ws/shares/:ask
//   POST   /api/workspaces/:ws/kit/:id/approve   (also puts the kit's checklist
//                                             and calendar on the plan board)
//   PATCH  /api/workspaces/:ws/agents         { on, note? }: the room's agents
//                                             switch (off until Kyron says)
//   PATCH  /api/workspaces/:ws/theme          { brand, accent?, headline?, reel_url? }:
//                                             the room's look (054)
//   GET    /api/workspaces/requests           every room's open requests, for
//                                             the Action Queue page
// The room (migration 053), a member of the workspace (or Kyron):
//   GET   /api/workspaces/:ws/tasks           the plan board
//   POST  /api/workspaces/:ws/tasks           { title, detail?, side, owner_name?, due? }
//   PATCH /api/workspaces/:ws/tasks/:id       { …, status? }: done, reopen, drop
//   GET   /api/workspaces/:ws/requests        requests from the room to Kyron
//   POST  /api/workspaces/:ws/requests        { title, detail? }
//   PATCH /api/workspaces/:ws/requests/:id    { status: closed | open }
//   GET   /api/workspaces/:ws/updates         the room's history (?task= or ?request=
//                                             for one thread)
//   POST  /api/workspaces/:ws/updates         { body, task_id?, request_id? }
//
// The Studio (migration 059: Review, Footage drop, Creative board, Learn) is
// in routes/workspace-studio.js, mounted at the end of this file.
//
// A member's answer is their decision on their item. Anything that sends,
// spends, merges, deletes or touches consent still waits for Kyron's yes in
// chat, as on his own queue. Nothing here emails anyone. A new request
// sends Kyron a phone notification that carries a count, never its words.

"use strict";

const express = require("express");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { isStaff, staffEmails, ROLES: ACCOUNT_ROLES } = require("../utils/staff");
const { getSupabase } = require("../utils/supabase");
const W = require("../utils/workspaces");
const Q = require("../utils/cos-queue");
const K = require("../utils/workspace-kit");

const router = express.Router();
const PASSWORD_MIN = 10;
const hashToken = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");
const newToken = () => crypto.randomBytes(32).toString("base64url");
const ITEM_COLS = "ask,title,detail,action,area,kind,sort,rank,status,mode,chat_yes,undoable,money,minor,due,source_url,note,held_until,item_created_at,synced_at,synced_by,pick,pick_answer,owner,eta,status_at";
const MEMBER_COLS = "id,workspace,email,name,role,status,joined_at";
const INVITE_COLS = "id,workspace,email,name,role,expires_at,used_at,revoked_at,created_at";
const RUN_COLS = "id,workspace,kind,section,status,requested_by,note,kit_id,started_at,finished_at";
const KIT_COLS = "id,workspace,version,intake_id,kit,issues,status,model,requested_by,approved_by,approved_at,created_at";
const TASK_COLS = "id,workspace,title,detail,side,owner_name,due,status,source,kit_id,kit_ref,note,created_by,created_at,updated_at,done_by,done_at";
const REQ_COLS = "id,workspace,title,detail,status,raised_by,raised_at,answered_by,answered_at,closed_by,closed_at,updated_at";
const UPD_COLS = "id,workspace,kind,task_id,request_id,body,author,created_at";
const push = require("../utils/push");
const M = require("../utils/workspace-mail");
const NUM_COLS = "id,workspace,label,value,goal,retired,entered_by,created_at";

const notSetUp = (e) => !!e && (e.code === "42P01" || e.code === "PGRST205" || /relation .* does not exist|Could not find the table/i.test(String(e.message || "")));
function fail(res, e, where) {
  if (notSetUp(e)) return res.status(503).json({ error: "workspaces_not_set_up" });
  console.error("[workspaces]", where || "", e && (e.message || e));
  return res.status(500).json({ error: "server_error" });
}
const safe = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => fail(res, e, req.path));
function db(res) {
  const sb = getSupabase();
  if (!sb) {
    res.status(503).json({ error: "supabase_unavailable" });
    return null;
  }
  return sb;
}
function signedIn(req, res, next) {
  if (!W.emailOf(req)) return res.status(401).json({ error: "not_authenticated" });
  next();
}
function ownerOnly(req, res, next) {
  if (!isStaff(req)) return res.status(403).json({ error: "owner_only" });
  next();
}
// The workspace in the path, if this person may open it: req.ws, req.wsRole.
// Anyone else gets the same 404 a missing workspace gets.
async function loadWs(req, res, next) {
  try {
    const sb = db(res);
    if (!sb) return;
    if (!W.emailOf(req)) return res.status(401).json({ error: "not_authenticated" });
    const slug = String(req.params.ws || "");
    if (!W.SLUG_RE.test(slug)) return res.status(404).json({ error: "not_found" });
    const a = await W.access(sb, req);
    const ws = a.list.find((w) => w.slug === slug);
    if (!ws) return res.status(404).json({ error: "not_found" });
    req.sb = sb;
    req.ws = ws;
    req.wsRole = ws.role;
    next();
  } catch (e) {
    fail(res, e, "access");
  }
}
function actor(req, res, next) {
  if (!W.canAct(req.wsRole)) return res.status(403).json({ error: "viewer_only" });
  next();
}

// Brute force on invite links: 20 tries a quarter hour per address.
const tries = new Map();
function throttled(req) {
  const key = req.ip || "x";
  const now = Date.now();
  const list = (tries.get(key) || []).filter((t) => now - t < 15 * 60 * 1000);
  list.push(now);
  tries.set(key, list);
  return list.length > 20;
}
function signIn(req, email, role) {
  return new Promise((resolve) => {
    req.session.regenerate((err) => {
      if (err) return resolve(false);
      req.session.userEmail = email;
      req.session.userRole = role;
      req.session.save((e2) => resolve(!e2));
    });
  });
}
async function inviteByToken(sb, token) {
  if (!token || String(token).length < 20 || String(token).length > 100) return null;
  const { data } = await sb.from("workspace_invites").select(INVITE_COLS + ",invited_by").eq("token_hash", hashToken(token)).maybeSingle();
  if (!data || data.used_at || data.revoked_at || new Date(data.expires_at) < new Date()) return null;
  return data;
}

// ── Joining ─────────────────────────────────────────────────────────────
router.get("/join/:token", safe(async (req, res) => {
  if (throttled(req)) return res.status(429).json({ error: "too_many_tries" });
  const sb = db(res);
  if (!sb) return;
  const inv = await inviteByToken(sb, req.params.token);
  if (!inv) return res.status(404).json({ error: "invite_not_valid", hint: "Ask Kyron for a new link." });
  const { data: ws } = await sb.from("workspaces").select("slug,name,status").eq("slug", inv.workspace).maybeSingle();
  if (!ws || ws.status !== "active") return res.status(404).json({ error: "invite_not_valid", hint: "Ask Kyron for a new link." });
  const { data: user } = await sb.from("users").select("email").eq("email", inv.email).maybeSingle();
  res.json({ workspace: ws.name, email: inv.email, name: inv.name || null, role: inv.role, has_account: !!user, password_min: PASSWORD_MIN });
}));

router.post("/join", safe(async (req, res) => {
  if (throttled(req)) return res.status(429).json({ error: "too_many_tries" });
  const sb = db(res);
  if (!sb) return;
  const inv = await inviteByToken(sb, req.body && req.body.token);
  if (!inv) return res.status(404).json({ error: "invite_not_valid", hint: "Ask Kyron for a new link." });
  const password = String((req.body && req.body.password) || "");
  const name = W.clean(req.body && req.body.name, 80) || inv.name || null;
  const { data: user, error: uErr } = await sb.from("users").select("email,hash,role").eq("email", inv.email).maybeSingle();
  if (uErr) return fail(res, uErr, "join");
  let role;
  if (user) {
    // An account already exists for this email: prove it's yours with its
    // password. (Someone who signed up with this email first can't use the
    // link without its password; Kyron sorts that out by hand.)
    if (!(await bcrypt.compare(password, user.hash || ""))) return res.status(401).json({ error: "wrong_password" });
    role = user.role || ACCOUNT_ROLES.LEGACY;
  } else {
    if (password.length < PASSWORD_MIN) return res.status(400).json({ error: "password_too_short", min: PASSWORD_MIN });
    const hash = await bcrypt.hash(password, 10);
    const { error } = await sb.from("users").insert({ email: inv.email, hash, role: ACCOUNT_ROLES.CREATOR });
    if (error) return fail(res, error, "join_user");
    role = ACCOUNT_ROLES.CREATOR;
  }
  // Use the invite first, so one link adds one person once.
  const { data: used, error: useErr } = await sb.from("workspace_invites").update({ used_at: new Date().toISOString() }).eq("id", inv.id).is("used_at", null).select("id");
  if (useErr) return fail(res, useErr, "join_use");
  if (!used || !used.length) return res.status(409).json({ error: "invite_already_used" });
  const now = new Date().toISOString();
  const { data: prior } = await sb.from("workspace_members").select("id").eq("workspace", inv.workspace).eq("email", inv.email).maybeSingle();
  const row = { workspace: inv.workspace, email: inv.email, name, role: inv.role, status: "active", invited_by: inv.invited_by || null, joined_at: now, updated_at: now };
  const w = prior
    ? await sb.from("workspace_members").update(row).eq("id", prior.id).select("id")
    : await sb.from("workspace_members").insert(row).select("id");
  if (w.error) return fail(res, w.error, "join_member");
  if (!(await signIn(req, inv.email, role))) return res.status(500).json({ error: "session_error" });
  res.json({ joined: inv.workspace, url: "/admin/workspace.html#" + inv.workspace });
}));

// ── Your workspaces ─────────────────────────────────────────────────────
// ── Sign-in links by email (055) ────────────────────────────────────────
// For people in a campaign room, never for Kyron or staff. The answer is the
// same whether or not the address is in a room, so it can't be used to find out.
router.get("/signin-link/available", (req, res) => res.json({ on: M.canSend() }));
router.post("/signin-link", safe(async (req, res) => {
  if (throttled(req)) return res.status(429).json({ error: "too_many_tries" });
  const email = String((req.body && req.body.email) || "").trim().toLowerCase();
  if (!/^[^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,}$/i.test(email) || email.length > 200) return res.status(400).json({ error: "invalid_email" });
  res.json({ ok: true });
  // The work happens after the answer, so its time says nothing either.
  setImmediate(() => sendSigninLink(email).catch((e) => console.warn("[workspaces] sign-in link:", e && e.message)));
}));
async function sendSigninLink(email) {
  const sb = getSupabase();
  if (!sb || !M.canSend() || staffEmails().has(email)) return false;
  const [m, u] = await Promise.all([
    sb.from("workspace_members").select("workspace").eq("email", email).eq("status", "active"),
    sb.from("users").select("role").eq("email", email).maybeSingle(),
  ]);
  if (m.error || !(m.data || []).length || u.error || !u.data) return false;
  if (["staff", "admin"].includes(String(u.data.role || ""))) return false;
  const hourAgo = new Date(Date.now() - 3600 * 1000).toISOString();
  const { data: recent, error: e2 } = await sb.from("workspace_signin_links").select("id").eq("email", email).gte("created_at", hourAgo);
  if (e2 || (recent || []).length >= 3) return false;
  const token = newToken(), now = new Date();
  const { error: e3 } = await sb.from("workspace_signin_links").insert({ email, token_hash: hashToken(token), created_at: now.toISOString(), expires_at: new Date(now.getTime() + 15 * 60 * 1000).toISOString() });
  if (e3) return false;
  const r = await M.signinLink(email, token);
  return !!(r && r.sent);
}
router.post("/signin", safe(async (req, res) => {
  if (throttled(req)) return res.status(429).json({ error: "too_many_tries" });
  const sb = db(res);
  if (!sb) return;
  const token = String((req.body && req.body.token) || "");
  if (token.length < 20 || token.length > 100) return res.status(400).json({ error: "link_not_valid" });
  const { data: link, error } = await sb.from("workspace_signin_links").select("id,email,expires_at,used_at").eq("token_hash", hashToken(token)).maybeSingle();
  if (error) return fail(res, error, "signin");
  if (!link || link.used_at || new Date(link.expires_at) < new Date()) return res.status(400).json({ error: "link_not_valid" });
  // Used first, so a second open of the same link fails.
  const { data: used, error: e2 } = await sb.from("workspace_signin_links").update({ used_at: new Date().toISOString() }).eq("id", link.id).is("used_at", null).select("id");
  if (e2) return fail(res, e2, "signin_use");
  if (!used || !used.length) return res.status(400).json({ error: "link_not_valid" });
  const [m, u] = await Promise.all([
    sb.from("workspace_members").select("workspace").eq("email", link.email).eq("status", "active").order("joined_at"),
    sb.from("users").select("role").eq("email", link.email).maybeSingle(),
  ]);
  if (m.error || !(m.data || []).length || !u.data || staffEmails().has(link.email) || ["staff", "admin"].includes(String(u.data.role || ""))) return res.status(400).json({ error: "link_not_valid" });
  if (!(await signIn(req, link.email, u.data.role || "creator"))) return res.status(500).json({ error: "signin_failed" });
  res.json({ ok: true, room: m.data[0].workspace });
}));

router.get("/mine", signedIn, safe(async (req, res) => {
  const sb = db(res);
  if (!sb) return;
  try {
    const a = await W.access(sb, req);
    res.json({ email: a.email, owner: a.owner, workspaces: a.list.map(W.viewWorkspace), kinds: W.KINDS, feeds: Object.fromEntries(Object.entries(W.FEEDS).map(([k, v]) => [k, v.label])) });
  } catch (e) {
    if (notSetUp(e)) return res.json({ email: W.emailOf(req), owner: isStaff(req), workspaces: [], set_up: false });
    throw e;
  }
}));

// Every share, for Kyron's Action Queue page.
router.get("/shares", signedIn, ownerOnly, safe(async (req, res) => {
  const sb = db(res);
  if (!sb) return;
  const [s, w] = await Promise.all([sb.from("cos_shares").select("ask,workspace,shared_at"), sb.from("workspaces").select("slug,name,status").order("name")]);
  if (s.error) return fail(res, s.error, "shares");
  if (w.error) return fail(res, w.error, "shares_ws");
  res.json({ shares: s.data || [], workspaces: (w.data || []).map((x) => ({ slug: x.slug, name: x.name, status: x.status })) });
}));

// Every room's requests that aren't closed, for Kyron's Action Queue page.
router.get("/requests", signedIn, ownerOnly, safe(async (req, res) => {
  const sb = db(res);
  if (!sb) return;
  const [r, w, m] = await Promise.all([
    sb.from("workspace_requests").select(REQ_COLS).in("status", ["open", "answered"]).order("raised_at", { ascending: false }).limit(100),
    sb.from("workspaces").select("slug,name"),
    sb.from("workspace_members").select("workspace,email,name"),
  ]);
  if (r.error) return fail(res, r.error, "all_requests");
  const wsName = new Map(((w && w.data) || []).map((x) => [x.slug, x.name]));
  const names = new Map(((m && m.data) || []).map((x) => [x.workspace + " " + x.email, x.name]));
  const list = (r.data || []).map((x) => ({
    ...W.viewRequest(x),
    workspace: x.workspace,
    workspace_name: wsName.get(x.workspace) || x.workspace,
    by: staffEmails().has(String(x.raised_by || "").toLowerCase()) ? "Kyron" : names.get(x.workspace + " " + x.raised_by) || "Someone on their team",
  }));
  list.sort((a, b) => (a.status === "open" ? 0 : 1) - (b.status === "open" ? 0 : 1) || String(b.raised_at).localeCompare(String(a.raised_at)));
  res.json({ requests: list, open: list.filter((x) => x.status === "open").length });
}));

router.post("/", signedIn, ownerOnly, safe(async (req, res) => {
  const sb = db(res);
  if (!sb) return;
  const input = W.workspaceInput(req.body);
  if (input.error) return res.status(400).json({ error: input.error });
  const { data, error } = await sb.from("workspaces").insert({ status: "active", ...input.value, feeds: input.value.feeds || [], created_by: W.emailOf(req) }).select("slug,name,kind,feeds,status").single();
  if (error && error.code === "23505") return res.status(409).json({ error: "slug_taken" });
  if (error) return fail(res, error, "create");
  res.status(201).json({ workspace: W.viewWorkspace({ ...data, role: "owner" }) });
}));

// ── One workspace ───────────────────────────────────────────────────────
router.get("/:ws", loadWs, safe(async (req, res) => {
  const sb = req.sb, slug = req.ws.slug;
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const [shares, intake, kit, runs] = await Promise.all([
    sb.from("cos_shares").select("ask").eq("workspace", slug),
    sb.from("workspace_intakes").select("status,saved_at,submitted_at,answers").eq("workspace", slug).order("saved_at", { ascending: false }).limit(1),
    sb.from("workspace_kits").select("id,version,status,created_at,issues").eq("workspace", slug).order("version", { ascending: false }).limit(1),
    sb.from("workspace_runs").select(RUN_COLS).eq("workspace", slug).gte("started_at", since).order("started_at", { ascending: false }),
  ]);
  for (const r of [shares, intake, kit, runs]) if (r.error) return fail(res, r.error, "overview");
  const asks = (shares.data || []).map((s) => s.ask);
  let open = 0, waiting = 0;
  if (asks.length) {
    const [items, taps] = await Promise.all([
      sb.from("cos_queue").select("ask,status").in("ask", asks),
      sb.from("cos_decisions").select("ask").in("ask", asks).is("taken_at", null).is("withdrawn_at", null),
    ]);
    if (items.error) return fail(res, items.error, "overview_items");
    const tapped = new Set((taps.data || []).map((t) => t.ask));
    for (const it of items.data || []) if (Q.OPEN.includes(it.status)) { open++; if (it.status === "waiting" && !tapped.has(it.ask)) waiting++; }
  }
  const lastIntake = (intake.data || [])[0] || null;
  const lastKit = (kit.data || [])[0] || null;
  // The room's plan board and requests (053). Before 053: none.
  const today = Q.etDate();
  const plan = { partner: 0, toj: 0, overdue: 0 }, asked = { open: 0, answered: 0 };
  let rooms = true, homeView = null;
  const [t, rq, ak] = await Promise.all([
    sb.from("workspace_tasks").select("id,title,side,owner_name,due,status,source,kit_id,kit_ref").eq("workspace", slug).in("status", ["open", "done"]).limit(1000),
    sb.from("workspace_requests").select("status").eq("workspace", slug).in("status", ["open", "answered"]),
    sb.from("workspace_kits").select("id,version,kit,approved_at").eq("workspace", slug).eq("status", "approved").limit(1),
  ]);
  if (ak.error) return fail(res, ak.error, "overview_kit");
  if (t.error || rq.error) {
    if (!notSetUp(t.error || rq.error)) return fail(res, t.error || rq.error, "overview_room");
    rooms = false;
  } else {
    for (const x of t.data || []) if (x.status === "open") { plan[x.side === "toj" ? "toj" : "partner"]++; if (x.due && x.due < today) plan.overdue++; }
    for (const x of rq.data || []) asked[x.status]++;
    homeView = homeOf(t.data || [], (ak.data || [])[0] || null, today);
  }
  const campaign = lastIntake && lastIntake.answers && typeof lastIntake.answers.campaign === "string" ? W.clean(lastIntake.answers.campaign, 80) : null;
  // The campaign's own numbers (055): typed in by the room, then what the
  // app already counts for this room's feeds. Four at most.
  let numbers = [];
  const nm = await sb.from("workspace_numbers").select(NUM_COLS).eq("workspace", slug).order("created_at", { ascending: false }).limit(200);
  if (nm.error && !notSetUp(nm.error)) return fail(res, nm.error, "overview_numbers");
  if (!nm.error) numbers = W.latestNumbers(nm.data);
  const feedData = {};
  for (const f of req.ws.feeds || []) {
    if (!W.FEEDS[f]) continue;
    const { data, error } = await sb.rpc(W.FEEDS[f].rpc);
    if (!error) feedData[f] = data;
  }
  // The Studio tabs (059): there before the switch is on for Kyron only.
  const studio = await studioRoutes.overview(req);
  const campaignNumbers = numbers.concat(W.feedNumbers(feedData, today)).slice(0, 4);
  let myEmails = null;
  if (req.wsRole !== "owner") {
    const me = await sb.from("workspace_members").select("emails").eq("workspace", slug).eq("email", W.emailOf(req)).maybeSingle();
    if (!me.error && me.data) myEmails = me.data.emails || "weekly";
  }
  res.json({
    tasks: plan,
    requests: asked,
    rooms,
    studio,
    home: homeView ? { ...homeView, campaign } : { campaign },
    numbers: campaignNumbers,
    me: { emails: myEmails },
    emails_ready: M.canSend(),
    workspace: W.viewWorkspace(req.ws),
    role: req.wsRole,
    can_act: W.canAct(req.wsRole),
    owner: req.wsRole === "owner",
    queue: { open, waiting_on_you: waiting },
    intake: lastIntake ? { status: lastIntake.status, saved_at: lastIntake.saved_at, submitted_at: lastIntake.submitted_at || null, missing: W.missing(lastIntake.answers) } : { status: "none", missing: W.REQUIRED },
    kit: lastKit ? { id: lastKit.id, version: lastKit.version, status: lastKit.status, created_at: lastKit.created_at, issues: (lastKit.issues || []).length } : null,
    runs_today: (runs.data || []).length,
    runs_left: Math.max(0, W.RUNS_PER_DAY - (runs.data || []).length),
    running: (runs.data || []).map((r) => W.viewRun(r)).filter((r) => r.status === "running").length,
    ai: K.configured(),
  });
}));

// What the room's home shows (the client template): the plan's numbers, this
// week's tasks, and the approved kit's posts ("drops") with how each stands.
function homeOf(tasks, kit, today) {
  const open = tasks.filter((x) => x.status === "open");
  const done = tasks.filter((x) => x.status === "done").length;
  const soon = W.addDays(today, 7);
  const byDue = (a, b) => String(a.due || "9999").localeCompare(String(b.due || "9999"));
  const dueSoon = open.filter((x) => x.due && x.due <= soon).sort(byDue);
  const week = (dueSoon.length ? dueSoon : open.slice().sort(byDue)).slice(0, 3).map((x) => ({ title: x.title, side: x.side, owner_name: x.owner_name || null, due: x.due || null, overdue: !!x.due && x.due < today, source: x.source }));
  const next = open.filter((x) => x.due && x.due >= today).sort(byDue)[0] || null;
  const daysTo = next ? Math.round((Date.parse(next.due + "T12:00:00Z") - Date.parse(today + "T12:00:00Z")) / 864e5) : null;
  let drops = [], weekNo = null, weeks = null;
  const cal = kit && kit.kit && Array.isArray(kit.kit.calendar) ? kit.kit.calendar : [];
  if (kit && cal.length) {
    const mine = new Map(tasks.filter((x) => x.kit_id === kit.id).map((x) => [x.kit_ref, x]));
    cal.slice(0, 12).forEach((w, i) => (Array.isArray(w && w.pieces) ? w.pieces : []).slice(0, 5).forEach((p, j) => {
      const what = W.clean(p && p.what, 80);
      if (!what) return;
      const task = mine.get("calendar:" + i + ":" + j);
      const status = task ? (task.status === "done" ? "done" : task.due && task.due < today ? "late" : task.due && task.due <= soon ? "now" : "next") : "next";
      drops.push({ week: Number(w && w.week) || i + 1, what, channel: W.clean(p && p.channel, 40) || null, status });
    }));
    const first = drops.findIndex((d) => d.status !== "done");
    const at = first < 0 ? Math.max(0, drops.length - 4) : Math.max(0, first - 1);
    drops = drops.slice(at, at + 4);
    weeks = Math.max(...cal.map((w, i) => Number(w && w.week) || i + 1));
    if (kit.approved_at) weekNo = Math.min(weeks, Math.max(1, Math.floor((Date.parse(today + "T12:00:00Z") - Date.parse(String(kit.approved_at).slice(0, 10) + "T12:00:00Z")) / (7 * 864e5)) + 1));
  }
  return { done, total: done + open.length, next_due: next ? next.due : null, days_to_next: daysTo, week, drops, week_no: weekNo, weeks };
}

// ── Kyron: the room's look (054) ─────────────────────────────────────────
router.patch("/:ws/theme", loadWs, ownerOnly, safe(async (req, res) => {
  const input = W.themeInput(req.body, req.ws);
  if (input.error) return res.status(400).json({ error: input.error });
  const now = new Date().toISOString();
  const { error } = await req.sb.from("workspaces").update({ theme: input.value, updated_at: now }).eq("slug", req.ws.slug);
  if (error) {
    if (error.code === "42703" || /theme/.test(String(error.message || ""))) return res.status(503).json({ error: "theme_not_set_up" });
    return fail(res, error, "theme");
  }
  res.json({ workspace: W.viewWorkspace({ ...req.ws, theme: input.value, role: "owner" }) });
}));

router.patch("/:ws", loadWs, ownerOnly, safe(async (req, res) => {
  const input = W.workspaceInput(req.body, { partial: true });
  if (input.error) return res.status(400).json({ error: input.error });
  delete input.value.slug;
  if (!Object.keys(input.value).length) return res.status(400).json({ error: "nothing_to_change" });
  const { data, error } = await req.sb.from("workspaces").update({ ...input.value, updated_at: new Date().toISOString() }).eq("slug", req.ws.slug).select("slug,name,kind,feeds,status");
  if (error) return fail(res, error, "update");
  res.json({ workspace: W.viewWorkspace({ ...data[0], agents_on: req.ws.agents_on, agents_note: req.ws.agents_note, theme: req.ws.theme, role: "owner" }) });
}));

// ── The shared queue ────────────────────────────────────────────────────
// Who answered, in words this workspace may see.
function byWords(email, req, names) {
  if (!email) return null;
  if (email === W.emailOf(req)) return "You";
  if (staffEmails().has(email)) return "Kyron";
  return names.get(email) || "Someone on your team";
}
async function sharedAsks(sb, slug) {
  const { data, error } = await sb.from("cos_shares").select("ask").eq("workspace", slug);
  if (error) throw error;
  return (data || []).map((s) => s.ask);
}

router.get("/:ws/queue", loadWs, safe(async (req, res) => {
  const sb = req.sb;
  const asks = await sharedAsks(sb, req.ws.slug);
  if (!asks.length) return res.json({ items: [], can_act: W.canAct(req.wsRole), next_run: viewNext() });
  const [items, taps, members] = await Promise.all([
    sb.from("cos_queue").select(ITEM_COLS).in("ask", asks),
    sb.from("cos_decisions").select(Q.DEC_COLS).in("ask", asks).is("taken_at", null).is("withdrawn_at", null),
    sb.from("workspace_members").select("email,name").eq("workspace", req.ws.slug),
  ]);
  for (const r of [items, taps, members]) if (r.error) return fail(res, r.error, "queue");
  const names = new Map((members.data || []).map((m) => [m.email, m.name || "Someone on your team"]));
  const tapBy = new Map((taps.data || []).map((d) => [d.ask, d]));
  const today = Q.etDate();
  const list = (items.data || []).map((r) => {
    const v = Q.viewItem(r, tapBy.get(r.ask), today);
    // A workspace sees who answered as a name, never an email address.
    if (v.pending) {
      v.pending.by = byWords(v.pending.decided_by, req, names);
      v.pending.mine = v.pending.decided_by === W.emailOf(req);
      delete v.pending.decided_by;
    }
    // Kyron's chat link and his source links stay his.
    if (req.wsRole !== "owner") {
      v.chat_url = null;
      v.source_url = null;
    }
    return v;
  });
  const order = (x) => (Q.OPEN.includes(x.status) ? 0 : 1) * 10 + (x.sort === "fire" ? 0 : x.sort === "decision" ? 1 : 2);
  list.sort((a, b) => order(a) - order(b) || (a.rank || 99) - (b.rank || 99) || String(a.ask).localeCompare(String(b.ask)));
  res.json({ items: list, can_act: W.canAct(req.wsRole), next_run: viewNext() });
}));
function viewNext() {
  const n = Q.nextRun();
  return n ? { run: n.run, label: n.label, at: n.at.toISOString() } : null;
}

router.post("/:ws/queue/:ask/decision", loadWs, actor, safe(async (req, res) => {
  const ask = String(req.params.ask || "");
  if (!Q.ASK_RE.test(ask)) return res.status(404).json({ error: "not_found" });
  const sb = req.sb;
  // Only items shared with this workspace; anything else is "not found".
  if (!(await sharedAsks(sb, req.ws.slug)).includes(ask)) return res.status(404).json({ error: "not_found" });
  const { data: item, error } = await sb.from("cos_queue").select(ITEM_COLS).eq("ask", ask).maybeSingle();
  if (error) return fail(res, error, "decision");
  if (!item) return res.status(404).json({ error: "not_found" });
  let body = req.body;
  if (body && body.pick === true) {
    const p = Q.pickBody(item);
    if (p.error) return res.status(400).json({ error: p.error });
    body = p.body;
  }
  const input = Q.decisionInput(body, item);
  if (input.error) return res.status(input.error === "item_closed" ? 409 : 400).json({ error: input.error });
  // Kyron's open answer stands: a member can't replace it.
  if (req.wsRole !== "owner") {
    const cur = await Q.openTap(sb, ask);
    if (cur.error) return fail(res, cur.error, "decision_tap");
    if (cur.data && staffEmails().has(String(cur.data.decided_by || "").toLowerCase())) return res.status(409).json({ error: "kyron_answered" });
  }
  const r = await Q.recordDecision(sb, ask, input.value, W.emailOf(req));
  if (r.fail) return fail(res, r.fail, "decision_record");
  if (r.error) return res.status(r.status).json({ error: r.error });
  const d = Q.viewDecision(r.decision);
  delete d.decided_by;
  res.status(201).json({ decision: { ...d, by: "You", mine: true }, needs_kyron: input.value.decision === "yes" && !!item.chat_yes, next_run: viewNext() });
}));

router.post("/:ws/queue/:ask/withdraw", loadWs, actor, safe(async (req, res) => {
  const ask = String(req.params.ask || "");
  if (!Q.ASK_RE.test(ask)) return res.status(404).json({ error: "not_found" });
  const sb = req.sb;
  if (!(await sharedAsks(sb, req.ws.slug)).includes(ask)) return res.status(404).json({ error: "not_found" });
  const cur = await Q.openTap(sb, ask);
  if (cur.error) return fail(res, cur.error, "withdraw");
  if (!cur.data) return res.status(404).json({ error: "nothing_to_withdraw" });
  // Your own answer only (Kyron may take back any).
  if (req.wsRole !== "owner" && String(cur.data.decided_by || "").toLowerCase() !== W.emailOf(req)) return res.status(403).json({ error: "not_your_answer" });
  const { data, error } = await sb.from("cos_decisions").update({ withdrawn_at: new Date().toISOString() }).eq("id", cur.data.id).is("taken_at", null).is("withdrawn_at", null).select("id");
  if (error) return fail(res, error, "withdraw_update");
  if (!data || !data.length) return res.status(409).json({ error: "already_taken" });
  res.json({ withdrawn: true });
}));

// ── The intake ──────────────────────────────────────────────────────────
async function lastIntake(sb, slug) {
  const { data, error } = await sb.from("workspace_intakes").select("id,answers,status,saved_by,saved_at,submitted_at").eq("workspace", slug).order("saved_at", { ascending: false }).limit(1);
  if (error) throw error;
  return (data || [])[0] || null;
}
router.get("/:ws/intake", loadWs, safe(async (req, res) => {
  const it = await lastIntake(req.sb, req.ws.slug);
  res.json({
    fields: W.INTAKE,
    answers: it ? it.answers : {},
    status: it ? it.status : "none",
    saved_at: it ? it.saved_at : null,
    submitted_at: it ? it.submitted_at || null : null,
    missing: W.missing(it ? it.answers : {}),
    can_act: W.canAct(req.wsRole),
  });
}));
router.put("/:ws/intake", loadWs, actor, safe(async (req, res) => {
  const input = W.intakeInput(req.body);
  if (input.error) return res.status(400).json(input);
  // Each save is a new row: the history of the answers is kept.
  const { data, error } = await req.sb.from("workspace_intakes").insert({ workspace: req.ws.slug, answers: input.value, status: "draft", saved_by: W.emailOf(req), saved_at: new Date().toISOString() }).select("id,answers,status,saved_at").single();
  if (error) return fail(res, error, "intake_save");
  res.json({ saved: true, answers: data.answers, status: data.status, saved_at: data.saved_at, missing: W.missing(data.answers) });
}));
router.post("/:ws/intake/submit", loadWs, actor, safe(async (req, res) => {
  const it = await lastIntake(req.sb, req.ws.slug);
  if (!it) return res.status(400).json({ error: "intake_empty", missing: W.REQUIRED });
  const miss = W.missing(it.answers);
  if (miss.length) return res.status(400).json({ error: "intake_incomplete", missing: miss });
  const { error } = await req.sb.from("workspace_intakes").update({ status: "submitted", submitted_at: new Date().toISOString() }).eq("id", it.id);
  if (error) return fail(res, error, "intake_submit");
  res.json({ submitted: true });
}));

// ── The kit ─────────────────────────────────────────────────────────────
router.get("/:ws/kit", loadWs, safe(async (req, res) => {
  const { data, error } = await req.sb.from("workspace_kits").select(KIT_COLS).eq("workspace", req.ws.slug).order("version", { ascending: false }).limit(20);
  if (error) return fail(res, error, "kit");
  const all = data || [];
  // The approved kit, or the newest draft.
  const current = all.find((k) => k.status === "approved") || all[0] || null;
  const newest = all[0] || null;
  res.json({
    kit: current ? W.viewKit(current) : null,
    newer_draft: newest && current && newest.id !== current.id ? { id: newest.id, version: newest.version } : null,
    versions: all.map((k) => ({ id: k.id, version: k.version, status: k.status, created_at: k.created_at, issues: (k.issues || []).length })),
    sections: Object.fromEntries(Object.entries(K.SECTIONS).map(([k, v]) => [k, v.label])),
    can_act: W.canAct(req.wsRole),
    owner: req.wsRole === "owner",
    ai: K.configured(),
  });
}));
router.get("/:ws/kit/:id", loadWs, safe(async (req, res) => {
  const { data, error } = await req.sb.from("workspace_kits").select(KIT_COLS).eq("workspace", req.ws.slug).eq("id", String(req.params.id)).maybeSingle();
  if (error) return fail(res, error, "kit_one");
  if (!data) return res.status(404).json({ error: "not_found" });
  res.json({ kit: W.viewKit(data) });
}));

// Runs started in the background; tests wait on them here.
const jobs = new Set();
router._jobs = jobs;
async function feedFacts(sb, ws) {
  const out = {};
  for (const f of ws.feeds || []) {
    if (!W.FEEDS[f]) continue;
    const { data, error } = await sb.rpc(W.FEEDS[f].rpc);
    if (!error && data != null) out[f] = data;
  }
  return out;
}
async function startRun(req, res, kind, section, work) {
  const sb = req.sb, slug = req.ws.slug;
  // No agent runs in a room until Kyron switches its agents on (053).
  if (req.ws.agents_on !== true) return res.status(409).json({ error: "agents_off" });
  if (!K.configured()) return res.status(503).json({ error: "ai_not_configured" });
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { data: recent, error: rErr } = await sb.from("workspace_runs").select(RUN_COLS).eq("workspace", slug).gte("started_at", since);
  if (rErr) return fail(res, rErr, "runs_count");
  if ((recent || []).length >= W.RUNS_PER_DAY) return res.status(429).json({ error: "runs_limit", limit: W.RUNS_PER_DAY });
  if ((recent || []).map((r) => W.viewRun(r)).some((r) => r.status === "running")) return res.status(409).json({ error: "run_in_progress" });
  const { data: run, error } = await sb.from("workspace_runs").insert({ workspace: slug, kind, section: section || null, status: "running", requested_by: W.emailOf(req), started_at: new Date().toISOString() }).select(RUN_COLS).single();
  if (error) return fail(res, error, "run_start");
  const job = (async () => {
    try {
      const out = await work();
      const { data: top } = await sb.from("workspace_kits").select("version").eq("workspace", slug).order("version", { ascending: false }).limit(1);
      const version = ((top && top[0] && top[0].version) || 0) + 1;
      const { data: kit, error: kErr } = await sb.from("workspace_kits").insert({ workspace: slug, version, intake_id: out.intake_id || null, kit: out.kit, issues: out.issues, status: "draft", model: out.model, requested_by: W.emailOf(req), created_at: new Date().toISOString() }).select("id").single();
      if (kErr) throw kErr;
      // Older drafts give way to the new one; an approved kit stays until
      // Kyron approves a newer one.
      await sb.from("workspace_kits").update({ status: "replaced" }).eq("workspace", slug).eq("status", "draft").lt("version", version);
      await sb.from("workspace_runs").update({ status: "done", kit_id: kit.id, finished_at: new Date().toISOString(), note: out.issues.length ? out.issues.length + " things for Kyron to check" : null }).eq("id", run.id);
    } catch (e) {
      const why = e && e.code === "bad_reply" ? "The agent's answer couldn't be read. Run it again." : e && e.code === "ai_not_configured" ? "The agents aren't set up on the server." : "The run failed. Run it again, or ask Kyron.";
      console.warn("[workspaces] run failed:", e && (e.message || e));
      await sb.from("workspace_runs").update({ status: "failed", finished_at: new Date().toISOString(), note: why }).eq("id", run.id);
    }
  })();
  jobs.add(job);
  job.finally(() => jobs.delete(job));
  res.status(202).json({ run: W.viewRun(run) });
}

router.post("/:ws/kit/build", loadWs, actor, safe(async (req, res) => {
  const it = await lastIntake(req.sb, req.ws.slug);
  if (!it || it.status !== "submitted") return res.status(400).json({ error: "intake_not_submitted" });
  const ws = req.ws, sb = req.sb;
  return startRun(req, res, "kit", null, async () => {
    const facts = await feedFacts(sb, ws);
    const out = await K.draftKit(ws, it.answers, facts);
    return { ...out, intake_id: it.id };
  });
}));
router.post("/:ws/kit/section", loadWs, actor, safe(async (req, res) => {
  const section = String((req.body && req.body.section) || "");
  if (!K.SECTIONS[section]) return res.status(400).json({ error: "invalid_section" });
  const ask = W.clean(req.body && req.body.ask, 400);
  const { data, error } = await req.sb.from("workspace_kits").select(KIT_COLS).eq("workspace", req.ws.slug).neq("status", "replaced").order("version", { ascending: false }).limit(1);
  if (error) return fail(res, error, "section_kit");
  const base = (data || [])[0];
  if (!base) return res.status(400).json({ error: "no_kit_yet" });
  const it = await lastIntake(req.sb, req.ws.slug);
  const ws = req.ws, sb = req.sb;
  return startRun(req, res, "section", section, async () => {
    const facts = await feedFacts(sb, ws);
    const out = await K.redoSection(ws, (it && it.answers) || {}, facts, base.kit, section, ask);
    return { ...out, intake_id: base.intake_id };
  });
}));
router.post("/:ws/kit/:id/approve", loadWs, ownerOnly, safe(async (req, res) => {
  const id = String(req.params.id);
  const { data: k, error } = await req.sb.from("workspace_kits").select("id,version,status,kit").eq("workspace", req.ws.slug).eq("id", id).maybeSingle();
  if (error) return fail(res, error, "approve");
  if (!k) return res.status(404).json({ error: "not_found" });
  if (k.status === "approved") return res.json({ approved: true, tasks_added: 0 });
  const now = new Date().toISOString();
  await req.sb.from("workspace_kits").update({ status: "replaced" }).eq("workspace", req.ws.slug).eq("status", "approved");
  const { error: e2 } = await req.sb.from("workspace_kits").update({ status: "approved", approved_by: W.emailOf(req), approved_at: now }).eq("id", id);
  if (e2) return fail(res, e2, "approve_update");
  const added = await kitToPlan(req, k);
  if (added.error) return fail(res, added.error, "approve_plan");
  res.json({ approved: true, tasks_added: added.count, tasks_dropped: added.dropped });
}));

// The approved kit's checklist and calendar go on the plan board, once per
// line. Open tasks from an older kit are dropped (not deleted): the newer kit
// replaces them. Tasks people added by hand stay as they are.
async function kitToPlan(req, k) {
  const sb = req.sb, slug = req.ws.slug, me = W.emailOf(req), now = new Date().toISOString();
  const wanted = W.tasksFromKit(k.kit, Q.etDate());
  const { data: have, error } = await sb.from("workspace_tasks").select("id,kit_id,kit_ref,status,source").eq("workspace", slug).eq("source", "kit");
  if (error) return notSetUp(error) ? { count: 0, dropped: 0 } : { error };
  const mine = new Set((have || []).filter((t) => t.kit_id === k.id).map((t) => t.kit_ref));
  const fresh = wanted.filter((t) => !mine.has(t.kit_ref)).map((t) => ({ ...t, workspace: slug, status: "open", source: "kit", kit_id: k.id, created_by: me, created_at: now, updated_at: now }));
  if (fresh.length) {
    const { error: e1 } = await sb.from("workspace_tasks").insert(fresh);
    if (e1) return { error: e1 };
  }
  const older = (have || []).filter((t) => t.kit_id !== k.id && t.status === "open").map((t) => t.id);
  if (older.length) {
    const { error: e2 } = await sb.from("workspace_tasks").update({ status: "dropped", note: "Replaced by kit v" + k.version, updated_at: now }).in("id", older).eq("status", "open");
    if (e2) return { error: e2 };
  }
  await record(sb, slug, me, "Approved kit v" + k.version + (fresh.length ? "; " + fresh.length + (fresh.length === 1 ? " task" : " tasks") + " added to the plan." : "."));
  return { count: fresh.length, dropped: older.length };
}

// ── The room's history ──────────────────────────────────────────────────
// What the app did, in plain words, written as an event. A failure here never
// stops the change it describes.
async function record(sb, slug, author, body, ids = {}) {
  try {
    const { error } = await sb.from("workspace_updates").insert({ workspace: slug, kind: "event", body: String(body).slice(0, 2000), author: author || null, task_id: ids.task_id || null, request_id: ids.request_id || null, created_at: new Date().toISOString() });
    if (error && !notSetUp(error)) console.warn("[workspaces] history:", error.message);
  } catch (e) {
    console.warn("[workspaces] history:", e && e.message);
  }
}
// Who did something, in words the room may see: never an email address.
async function namesOf(sb, slug) {
  const { data } = await sb.from("workspace_members").select("email,name").eq("workspace", slug);
  return new Map((data || []).map((m) => [m.email, m.name || "Someone on the team"]));
}
function who(email, req, names) {
  const e = String(email || "").toLowerCase();
  if (!e) return null;
  if (e === W.emailOf(req)) return "You";
  if (staffEmails().has(e)) return "Kyron";
  return names.get(e) || "Kyron's team";
}
const quoted = (t) => "“" + String(t).slice(0, 160) + "”";

// ── Kyron: the room's agents switch ─────────────────────────────────────
router.patch("/:ws/agents", loadWs, ownerOnly, safe(async (req, res) => {
  const b = req.body || {};
  if (typeof b.on !== "boolean") return res.status(400).json({ error: "invalid_switch" });
  const note = W.clean(b.note, 300) || null;
  const now = new Date().toISOString();
  const { data, error } = await req.sb.from("workspaces").update({ agents_on: b.on, agents_note: note, agents_changed_by: W.emailOf(req), agents_changed_at: now, updated_at: now }).eq("slug", req.ws.slug).select("slug,name,kind,feeds,status,agents_on,agents_note");
  if (error) return fail(res, error, "agents");
  // The reason stays Kyron's; the room sees only that it changed.
  await record(req.sb, req.ws.slug, W.emailOf(req), b.on ? "Turned the agents on in this room." : "Turned the agents off in this room.");
  res.json({ workspace: W.viewWorkspace({ ...data[0], theme: req.ws.theme, role: "owner" }) });
}));

// ── The plan board ──────────────────────────────────────────────────────
router.get("/:ws/tasks", loadWs, safe(async (req, res) => {
  const { data, error } = await req.sb.from("workspace_tasks").select(TASK_COLS).eq("workspace", req.ws.slug).order("created_at", { ascending: true }).limit(500);
  if (error) return fail(res, error, "tasks");
  const today = Q.etDate();
  const names = await namesOf(req.sb, req.ws.slug);
  const list = (data || []).map((t) => ({ ...W.viewTask(t, today), by: who(t.created_by, req, names), mine: String(t.created_by || "").toLowerCase() === W.emailOf(req) }));
  const rank = (t) => ({ open: 0, done: 1, dropped: 2 }[t.status] ?? 3);
  list.sort((a, b) => rank(a) - rank(b) || (a.status === "open" ? String(a.due || "9999").localeCompare(String(b.due || "9999")) : String(b.done_at || b.updated_at || "").localeCompare(String(a.done_at || a.updated_at || ""))));
  res.json({ tasks: list, today, can_act: W.canAct(req.wsRole), owner: req.wsRole === "owner" });
}));
router.post("/:ws/tasks", loadWs, actor, safe(async (req, res) => {
  const input = W.taskInput(req.body);
  if (input.error) return res.status(400).json({ error: input.error });
  const now = new Date().toISOString();
  const { data, error } = await req.sb.from("workspace_tasks").insert({ ...input.value, workspace: req.ws.slug, status: "open", source: "manual", created_by: W.emailOf(req), created_at: now, updated_at: now }).select(TASK_COLS).single();
  if (error) return fail(res, error, "task_add");
  await record(req.sb, req.ws.slug, W.emailOf(req), "Added a task: " + quoted(data.title), { task_id: data.id });
  res.status(201).json({ task: { ...W.viewTask(data, Q.etDate()), by: "You", mine: true } });
}));
router.patch("/:ws/tasks/:id", loadWs, actor, safe(async (req, res) => {
  const input = W.taskInput(req.body, { partial: true });
  if (input.error) return res.status(400).json({ error: input.error });
  if (!Object.keys(input.value).length) return res.status(400).json({ error: "nothing_to_change" });
  const { data: t, error } = await req.sb.from("workspace_tasks").select(TASK_COLS).eq("workspace", req.ws.slug).eq("id", String(req.params.id)).maybeSingle();
  if (error) return fail(res, error, "task");
  if (!t) return res.status(404).json({ error: "not_found" });
  const me = W.emailOf(req), now = new Date().toISOString();
  // Dropping a task is for Kyron or whoever added it.
  if (input.value.status === "dropped" && req.wsRole !== "owner" && String(t.created_by || "").toLowerCase() !== me) return res.status(403).json({ error: "not_your_task" });
  const patch = { ...input.value, updated_at: now };
  if (input.value.status === "done" && t.status !== "done") Object.assign(patch, { done_by: me, done_at: now });
  if (input.value.status === "open" && t.status !== "open") Object.assign(patch, { done_by: null, done_at: null, note: null });
  const { data, error: e2 } = await req.sb.from("workspace_tasks").update(patch).eq("id", t.id).eq("workspace", req.ws.slug).select(TASK_COLS);
  if (e2) return fail(res, e2, "task_update");
  if (input.value.status && input.value.status !== t.status) {
    await record(req.sb, req.ws.slug, me, ({ done: "Marked done: ", open: "Reopened: ", dropped: "Dropped: " }[input.value.status]) + quoted(t.title), { task_id: t.id });
  }
  res.json({ task: W.viewTask(data[0], Q.etDate()) });
}));

// ── Requests to Kyron ───────────────────────────────────────────────────
router.notify = (emails, payload) => push.notify(emails, payload);
router.get("/:ws/requests", loadWs, safe(async (req, res) => {
  const { data, error } = await req.sb.from("workspace_requests").select(REQ_COLS).eq("workspace", req.ws.slug).order("raised_at", { ascending: false }).limit(200);
  if (error) return fail(res, error, "requests");
  const names = await namesOf(req.sb, req.ws.slug);
  const list = (data || []).map((r) => ({ ...W.viewRequest(r), by: who(r.raised_by, req, names), mine: String(r.raised_by || "").toLowerCase() === W.emailOf(req) }));
  const rank = (r) => ({ open: 0, answered: 1, closed: 2 }[r.status] ?? 3);
  list.sort((a, b) => rank(a) - rank(b) || String(b.raised_at).localeCompare(String(a.raised_at)));
  res.json({ requests: list, can_act: W.canAct(req.wsRole), owner: req.wsRole === "owner" });
}));
router.post("/:ws/requests", loadWs, actor, safe(async (req, res) => {
  const input = W.requestInput(req.body);
  if (input.error) return res.status(400).json({ error: input.error });
  const now = new Date().toISOString(), me = W.emailOf(req);
  const { data, error } = await req.sb.from("workspace_requests").insert({ ...input.value, workspace: req.ws.slug, status: "open", raised_by: me, raised_at: now, updated_at: now }).select(REQ_COLS).single();
  if (error) return fail(res, error, "request_add");
  await record(req.sb, req.ws.slug, me, "Raised a request: " + quoted(data.title), { request_id: data.id });
  if (req.wsRole !== "owner") {
    // Kyron's phone: a count and a link, never the room's name or the words.
    const { data: open } = await req.sb.from("workspace_requests").select("id").eq("status", "open");
    const n = (open || []).length || 1;
    Promise.resolve()
      .then(() => router.notify([...staffEmails()], { title: "A campaign room sent a request", body: n === 1 ? "1 request is waiting for you." : n + " requests are waiting for you.", url: "/admin/action-queue.html#rooms", tag: "workspace-requests" }))
      .catch((e) => console.warn("[workspaces] request push:", e && e.message));
  }
  res.status(201).json({ request: { ...W.viewRequest(data), by: "You", mine: true } });
}));
router.patch("/:ws/requests/:id", loadWs, actor, safe(async (req, res) => {
  const status = req.body && req.body.status;
  if (!["closed", "open"].includes(status)) return res.status(400).json({ error: "invalid_status" });
  const { data: r, error } = await req.sb.from("workspace_requests").select(REQ_COLS).eq("workspace", req.ws.slug).eq("id", String(req.params.id)).maybeSingle();
  if (error) return fail(res, error, "request");
  if (!r) return res.status(404).json({ error: "not_found" });
  if (r.status === status) return res.json({ request: W.viewRequest(r) });
  const me = W.emailOf(req), now = new Date().toISOString();
  const patch = status === "closed" ? { status, closed_by: me, closed_at: now, updated_at: now } : { status: "open", closed_by: null, closed_at: null, updated_at: now };
  const { data, error: e2 } = await req.sb.from("workspace_requests").update(patch).eq("id", r.id).eq("workspace", req.ws.slug).select(REQ_COLS);
  if (e2) return fail(res, e2, "request_update");
  await record(req.sb, req.ws.slug, me, (status === "closed" ? "Closed the request " : "Reopened the request ") + quoted(r.title), { request_id: r.id });
  res.json({ request: W.viewRequest(data[0]) });
}));

// ── Updates: notes and comments ─────────────────────────────────────────
router.get("/:ws/updates", loadWs, safe(async (req, res) => {
  let q = req.sb.from("workspace_updates").select(UPD_COLS).eq("workspace", req.ws.slug);
  const thread = req.query.task ? ["task_id", String(req.query.task)] : req.query.request ? ["request_id", String(req.query.request)] : null;
  if (thread) q = q.eq(thread[0], thread[1]);
  const { data, error } = await q.order("created_at", { ascending: !!thread }).limit(thread ? 200 : 100);
  if (error) return fail(res, error, "updates");
  const names = await namesOf(req.sb, req.ws.slug);
  res.json({ updates: (data || []).map((u) => ({ ...W.viewUpdate(u), by: who(u.author, req, names) })), can_act: W.canAct(req.wsRole) });
}));
router.post("/:ws/updates", loadWs, actor, safe(async (req, res) => {
  const input = W.noteInput(req.body);
  if (input.error) return res.status(400).json({ error: input.error });
  const sb = req.sb, slug = req.ws.slug, me = W.emailOf(req), now = new Date().toISOString();
  const v = input.value;
  // A comment belongs to a task or request in this room; anything else is "not found".
  let reqRow = null;
  if (v.task_id) {
    const { data, error } = await sb.from("workspace_tasks").select("id").eq("workspace", slug).eq("id", v.task_id).maybeSingle();
    if (error) return fail(res, error, "comment_task");
    if (!data) return res.status(404).json({ error: "not_found" });
  }
  if (v.request_id) {
    const { data, error } = await sb.from("workspace_requests").select(REQ_COLS).eq("workspace", slug).eq("id", v.request_id).maybeSingle();
    if (error) return fail(res, error, "comment_request");
    if (!data) return res.status(404).json({ error: "not_found" });
    reqRow = data;
  }
  const kind = v.task_id || v.request_id ? "comment" : "note";
  const { data, error } = await sb.from("workspace_updates").insert({ workspace: slug, kind, body: v.body, task_id: v.task_id, request_id: v.request_id, author: me, created_at: now }).select(UPD_COLS).single();
  if (error) return fail(res, error, "note");
  // A reply from Kyron answers the request; one from the room puts it back
  // with him. A closed request stays closed until someone reopens it.
  if (reqRow && reqRow.status !== "closed") {
    const patch = req.wsRole === "owner" ? { status: "answered", answered_by: me, answered_at: now, updated_at: now } : { status: "open", updated_at: now };
    if (patch.status !== reqRow.status || req.wsRole === "owner") {
      const { error: e2 } = await sb.from("workspace_requests").update(patch).eq("id", reqRow.id).eq("workspace", slug);
      if (e2) return fail(res, e2, "request_reply");
    }
    // Kyron answered: whoever raised it hears, if the room's emails are on.
    if (req.wsRole === "owner") M.answered(sb, req.ws, reqRow).catch((e) => console.warn("[workspaces] answered note:", e && e.message));
  }
  res.status(201).json({ update: { ...W.viewUpdate(data), by: "You" } });
}));

// ── The campaign's numbers (055) ────────────────────────────────────────
router.get("/:ws/numbers", loadWs, safe(async (req, res) => {
  const { data, error } = await req.sb.from("workspace_numbers").select(NUM_COLS).eq("workspace", req.ws.slug).order("created_at", { ascending: false }).limit(300);
  if (error) return fail(res, error, "numbers");
  const names = await namesOf(req.sb, req.ws.slug);
  const history = (data || []).slice(0, 50).map((n) => ({ label: n.label, value: n.value === null ? null : Number(n.value), goal: n.goal === null ? null : Number(n.goal), retired: n.retired, at: n.created_at, by: who(n.entered_by, req, names) }));
  res.json({ numbers: W.latestNumbers(data), history, can_act: W.canAct(req.wsRole) });
}));
router.post("/:ws/numbers", loadWs, actor, safe(async (req, res) => {
  const input = W.numberInput(req.body);
  if (input.error) return res.status(400).json({ error: input.error });
  const { data: have, error: e0 } = await req.sb.from("workspace_numbers").select("label,retired,value,created_at").eq("workspace", req.ws.slug).order("created_at", { ascending: false }).limit(300);
  if (e0) return fail(res, e0, "numbers");
  const live = W.latestNumbers(have);
  const same = live.find((n) => n.label.toLowerCase() === input.value.label.toLowerCase());
  if (!same && live.length >= 8) return res.status(409).json({ error: "too_many_numbers" });
  const v = { ...input.value, label: same ? same.label : input.value.label };
  const now = new Date().toISOString();
  const { error } = await req.sb.from("workspace_numbers").insert({ workspace: req.ws.slug, label: v.label, value: v.value, goal: v.goal, retired: false, entered_by: W.emailOf(req), created_at: now });
  if (error) return fail(res, error, "number_add");
  await record(req.sb, req.ws.slug, W.emailOf(req), "Updated " + v.label + ": " + v.value.toLocaleString("en-US") + (v.goal ? " of " + v.goal.toLocaleString("en-US") : "") + ".");
  res.status(201).json({ number: { label: v.label, value: v.value, goal: v.goal, as_of: now, source: "typed" } });
}));
router.post("/:ws/numbers/retire", loadWs, actor, safe(async (req, res) => {
  const label = W.clean(req.body && req.body.label, 40);
  if (!label) return res.status(400).json({ error: "label_required" });
  const { data: have, error: e0 } = await req.sb.from("workspace_numbers").select("label,retired,value,created_at").eq("workspace", req.ws.slug).order("created_at", { ascending: false }).limit(300);
  if (e0) return fail(res, e0, "numbers");
  const same = W.latestNumbers(have).find((n) => n.label.toLowerCase() === label.toLowerCase());
  if (!same) return res.status(404).json({ error: "not_found" });
  const { error } = await req.sb.from("workspace_numbers").insert({ workspace: req.ws.slug, label: same.label, value: null, goal: null, retired: true, entered_by: W.emailOf(req), created_at: new Date().toISOString() });
  if (error) return fail(res, error, "number_retire");
  await record(req.sb, req.ws.slug, W.emailOf(req), "Took " + same.label + " off the home page.");
  res.json({ retired: true });
}));

// ── Emails (055): the room's switch (Kyron) and each person's own ───────
router.patch("/:ws/emails", loadWs, ownerOnly, safe(async (req, res) => {
  const on = req.body && req.body.on;
  if (typeof on !== "boolean") return res.status(400).json({ error: "invalid_switch" });
  const { error } = await req.sb.from("workspaces").update({ emails_on: on, updated_at: new Date().toISOString() }).eq("slug", req.ws.slug);
  if (error) {
    if (error.code === "42703" || /emails_on/.test(String(error.message || ""))) return res.status(503).json({ error: "emails_not_set_up" });
    return fail(res, error, "emails");
  }
  await record(req.sb, req.ws.slug, W.emailOf(req), on ? "Turned on emails from this room." : "Turned off emails from this room.");
  res.json({ emails_on: on, ready: M.canSend() });
}));
router.patch("/:ws/me/emails", loadWs, safe(async (req, res) => {
  if (req.wsRole === "owner") return res.status(400).json({ error: "owner_not_a_member" });
  const choice = req.body && req.body.emails;
  if (!["weekly", "off"].includes(choice)) return res.status(400).json({ error: "invalid_choice" });
  const { data, error } = await req.sb.from("workspace_members").update({ emails: choice }).eq("workspace", req.ws.slug).eq("email", W.emailOf(req)).select("emails");
  if (error) {
    if (error.code === "42703" || /emails/.test(String(error.message || ""))) return res.status(503).json({ error: "emails_not_set_up" });
    return fail(res, error, "my_emails");
  }
  if (!data || !data.length) return res.status(404).json({ error: "not_found" });
  res.json({ emails: data[0].emails });
}));

// ── Runs, feeds, members ────────────────────────────────────────────────
router.get("/:ws/runs", loadWs, safe(async (req, res) => {
  const { data, error } = await req.sb.from("workspace_runs").select(RUN_COLS).eq("workspace", req.ws.slug).order("started_at", { ascending: false }).limit(30);
  if (error) return fail(res, error, "runs");
  const members = await req.sb.from("workspace_members").select("email,name").eq("workspace", req.ws.slug);
  const names = new Map(((members && members.data) || []).map((m) => [m.email, m.name || "Someone on your team"]));
  res.json({
    runs: (data || []).map((r) => {
      const v = W.viewRun(r);
      v.by = byWords(v.requested_by, req, names);
      delete v.requested_by;
      return v;
    }),
  });
}));
router.get("/:ws/runs/:id", loadWs, safe(async (req, res) => {
  const { data, error } = await req.sb.from("workspace_runs").select(RUN_COLS).eq("workspace", req.ws.slug).eq("id", String(req.params.id)).maybeSingle();
  if (error) return fail(res, error, "run");
  if (!data) return res.status(404).json({ error: "not_found" });
  const v = W.viewRun(data);
  delete v.requested_by;
  res.json({ run: v });
}));
router.get("/:ws/feeds", loadWs, safe(async (req, res) => {
  const out = {};
  for (const f of req.ws.feeds || []) {
    if (!W.FEEDS[f]) continue;
    const { data, error } = await req.sb.rpc(W.FEEDS[f].rpc);
    out[f] = error ? { error: "unavailable" } : data;
    if (error && !notSetUp(error)) console.warn("[workspaces] feed failed:", f, error.message);
  }
  res.json({ feeds: out, labels: Object.fromEntries(Object.entries(W.FEEDS).map(([k, v]) => [k, v.label])) });
}));
router.get("/:ws/members", loadWs, safe(async (req, res) => {
  const owner = req.wsRole === "owner";
  const { data, error } = await req.sb.from("workspace_members").select(MEMBER_COLS).eq("workspace", req.ws.slug).order("joined_at");
  if (error) return fail(res, error, "members");
  const members = (data || []).filter((m) => owner || m.status === "active").map((m) => {
    const v = W.viewMember(m);
    // Members see each other's names and roles; emails are Kyron's to see.
    if (!owner) v.email = m.email === W.emailOf(req) ? m.email : null;
    return v;
  });
  let invites = [];
  if (owner) {
    const { data: inv, error: e2 } = await req.sb.from("workspace_invites").select(INVITE_COLS).eq("workspace", req.ws.slug).is("used_at", null).is("revoked_at", null).order("created_at", { ascending: false });
    if (e2) return fail(res, e2, "invites");
    invites = (inv || []).map(W.viewInvite);
  }
  res.json({ members, invites, owner });
}));

// ── Kyron: invites, members, shares ─────────────────────────────────────
router.post("/:ws/invites", loadWs, ownerOnly, safe(async (req, res) => {
  const input = W.inviteInput(req.body);
  if (input.error) return res.status(400).json({ error: input.error });
  const token = newToken();
  const row = { ...input.value, workspace: req.ws.slug, token_hash: hashToken(token), invited_by: W.emailOf(req), expires_at: new Date(Date.now() + W.INVITE_DAYS * 86400000).toISOString(), created_at: new Date().toISOString() };
  const { data, error } = await req.sb.from("workspace_invites").insert(row).select(INVITE_COLS).single();
  if (error) return fail(res, error, "invite");
  // The link is shown once; only its hash is kept.
  res.status(201).json({ invite: W.viewInvite(data), token, path: "/admin/join.html#" + token });
}));
router.post("/:ws/invites/:id/renew", loadWs, ownerOnly, safe(async (req, res) => {
  const token = newToken();
  const { data, error } = await req.sb.from("workspace_invites")
    .update({ token_hash: hashToken(token), expires_at: new Date(Date.now() + W.INVITE_DAYS * 86400000).toISOString() })
    .eq("id", String(req.params.id)).eq("workspace", req.ws.slug).is("used_at", null).is("revoked_at", null).select(INVITE_COLS);
  if (error) return fail(res, error, "renew");
  if (!data || !data.length) return res.status(404).json({ error: "not_found" });
  res.json({ invite: W.viewInvite(data[0]), token, path: "/admin/join.html#" + token });
}));
router.delete("/:ws/invites/:id", loadWs, ownerOnly, safe(async (req, res) => {
  const { data, error } = await req.sb.from("workspace_invites").update({ revoked_at: new Date().toISOString() }).eq("id", String(req.params.id)).eq("workspace", req.ws.slug).is("used_at", null).is("revoked_at", null).select("id");
  if (error) return fail(res, error, "revoke");
  if (!data || !data.length) return res.status(404).json({ error: "not_found" });
  res.json({ revoked: true });
}));
router.patch("/:ws/members/:id", loadWs, ownerOnly, safe(async (req, res) => {
  const b = req.body || {};
  const patch = {};
  if (b.role !== undefined) {
    if (!W.ROLES.includes(b.role)) return res.status(400).json({ error: "invalid_role" });
    patch.role = b.role;
  }
  if (b.status !== undefined) {
    if (!["active", "removed"].includes(b.status)) return res.status(400).json({ error: "invalid_status" });
    patch.status = b.status;
  }
  if (!Object.keys(patch).length) return res.status(400).json({ error: "nothing_to_change" });
  const { data, error } = await req.sb.from("workspace_members").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", String(req.params.id)).eq("workspace", req.ws.slug).select(MEMBER_COLS);
  if (error) return fail(res, error, "member");
  if (!data || !data.length) return res.status(404).json({ error: "not_found" });
  res.json({ member: W.viewMember(data[0]) });
}));
router.post("/:ws/shares", loadWs, ownerOnly, safe(async (req, res) => {
  const asks = Array.isArray(req.body && req.body.asks) ? [...new Set(req.body.asks.map(String))] : [];
  if (!asks.length || asks.length > 50 || !asks.every((a) => Q.ASK_RE.test(a))) return res.status(400).json({ error: "invalid_asks" });
  const { data: known, error: kErr } = await req.sb.from("cos_queue").select("ask").in("ask", asks);
  if (kErr) return fail(res, kErr, "share_items");
  const found = new Set((known || []).map((k) => k.ask));
  const rows = asks.filter((a) => found.has(a)).map((ask) => ({ ask, workspace: req.ws.slug, shared_by: W.emailOf(req), shared_at: new Date().toISOString() }));
  if (!rows.length) return res.status(404).json({ error: "not_found" });
  const { data: have } = await req.sb.from("cos_shares").select("ask").eq("workspace", req.ws.slug).in("ask", rows.map((r) => r.ask));
  const already = new Set((have || []).map((h) => h.ask));
  const fresh = rows.filter((r) => !already.has(r.ask));
  if (fresh.length) {
    const { error } = await req.sb.from("cos_shares").insert(fresh);
    if (error) return fail(res, error, "share");
  }
  res.status(201).json({ shared: rows.map((r) => r.ask), missing: asks.filter((a) => !found.has(a)) });
}));
router.delete("/:ws/shares/:ask", loadWs, ownerOnly, safe(async (req, res) => {
  const ask = String(req.params.ask || "");
  if (!Q.ASK_RE.test(ask)) return res.status(404).json({ error: "not_found" });
  const { error } = await req.sb.from("cos_shares").delete().eq("ask", ask).eq("workspace", req.ws.slug);
  if (error) return fail(res, error, "unshare");
  res.json({ unshared: ask });
}));

// ── The Studio (059) ────────────────────────────────────────────────────
const studioRoutes = require("./workspace-studio")(router, { loadWs, actor, ownerOnly, safe, fail, notSetUp, namesOf, who, record });

module.exports = router;
