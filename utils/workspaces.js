// Campaign workspaces: who may open which workspace, and what each one shows
// (migration 052, routes/workspaces.js, docs/workspaces.md).
//
// The rule everything here keeps: a person sees only the workspaces they are
// an active member of, and inside one only what belongs to it. Kyron (staff,
// on ADMIN_EMAILS) is the owner of every workspace.
//
//   roles    lead, member   answer shared items, edit the intake, run agents
//            viewer         reads only
//   feeds    the app's own data a workspace shows, as counts and plain facts
//            (the database functions in 052 never return a name or contact)

"use strict";

const { isStaff } = require("./staff");

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLES = Object.freeze(["lead", "member", "viewer"]);
const KINDS = Object.freeze({ client: "Client", partner: "Partner", team: "Team", owner: "TOJ" });
const FEEDS = Object.freeze({
  pylon_events: { label: "Pylon stops", rpc: "workspace_feed_pylon" },
  stl_retreats: { label: "Retreats", rpc: "workspace_feed_stl" },
  sm_bookings: { label: "Bookings", rpc: "workspace_feed_bookings" },
});
const INVITE_DAYS = 7;
const RUNS_PER_DAY = 12; // agent runs a workspace may start in a day
const RUN_STALE_MIN = 15; // a run still "running" after this was cut off

const clean = (s, max) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, max);
const emailOf = (req) => String((req && req.session && req.session.userEmail) || "").trim().toLowerCase();

// Contact details never go into a workspace's records: an email address or a
// phone number in an answer is replaced before it is saved or sent to a model.
function scrub(text) {
  return String(text == null ? "" : text)
    .replace(/[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/gi, "[contact removed]")
    .replace(/(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g, "[contact removed]");
}

// ── The intake ──────────────────────────────────────────────────────────
// What the kit agent needs to build a campaign kit. Plain questions; the
// first four are needed before the agent runs.
const INTAKE = Object.freeze([
  { key: "campaign", label: "What is the campaign called?", max: 80, required: true },
  { key: "goal", label: "What does success look like, and by when?", hint: "A number and a date, if you have them: 40 teams registered by March 1.", max: 600, required: true },
  { key: "audience", label: "Who is it for?", hint: "Who they are, where they are, what they care about.", max: 600, required: true },
  { key: "offer", label: "What are you offering or promoting?", hint: "The event, product or service, and its price if it has one.", max: 600, required: true },
  { key: "dates", label: "Key dates and events", max: 600 },
  { key: "budget", label: "Budget for the campaign", max: 200 },
  { key: "channels", label: "Where you reach people now", hint: "Instagram, email list, text, events, partners, word of mouth.", max: 400 },
  { key: "assets", label: "What you already have", hint: "Film, photos, logo, website, email list, past results.", max: 600 },
  { key: "voice", label: "How you sound, and words to avoid", max: 400 },
  { key: "rules", label: "Partner or brand rules we have to follow", max: 600 },
  { key: "team", label: "Who on your side does what", hint: "Roles, not phone numbers.", max: 400 },
  { key: "minors", label: "Does the campaign involve athletes under 18?", choices: ["yes", "no", "not sure"], max: 10 },
  { key: "links", label: "Website and social links", max: 400 },
  { key: "notes", label: "Anything else we should know", max: 800 },
]);
const REQUIRED = INTAKE.filter((f) => f.required).map((f) => f.key);

// Clean the answers: known keys only, trimmed, capped, contacts removed.
function intakeInput(body) {
  const src = body && typeof body === "object" && !Array.isArray(body) ? body.answers || body : {};
  if (!src || typeof src !== "object" || Array.isArray(src)) return { error: "invalid_answers" };
  const out = {};
  for (const f of INTAKE) {
    if (src[f.key] == null) continue;
    let v = String(src[f.key]).replace(/\r\n/g, "\n").trim();
    if (f.choices) {
      v = v.toLowerCase();
      if (!f.choices.includes(v)) return { error: "invalid_choice", field: f.key };
    }
    if (v.length > f.max) return { error: "too_long", field: f.key, max: f.max };
    if (v) out[f.key] = scrub(v);
  }
  return { value: out };
}
function missing(answers) {
  return REQUIRED.filter((k) => !answers || !String(answers[k] || "").trim());
}

// ── Access ──────────────────────────────────────────────────────────────
// The workspaces a signed-in person may open, with their role in each.
// Staff (Kyron) gets every workspace as owner.
// Before migration 053 there is no agents switch: the agents run as they did.
// Newest columns first; an older database (before 059, 055, 054 or 053) falls back to
// what it has. Before 053 there is no agents switch: the agents run as they did.
const WS_COLS = "slug,name,kind,feeds,status,agents_on,agents_note,theme,emails_on,studio_on";
const WS_COLS_055 = "slug,name,kind,feeds,status,agents_on,agents_note,theme,emails_on";
const WS_COLS_054 = "slug,name,kind,feeds,status,agents_on,agents_note,theme";
const WS_COLS_053 = "slug,name,kind,feeds,status,agents_on,agents_note";
const WS_COLS_052 = "slug,name,kind,feeds,status";
const missingCol = (e) => !!e && (e.code === "42703" || /agents_(on|note)|theme|emails_on|studio_on/.test(String(e.message || "")));
async function workspacesWhere(sb, slugs) {
  const q = (cols) => {
    let b = sb.from("workspaces").select(cols);
    if (slugs) b = b.in("slug", slugs);
    return b.order("name");
  };
  let r = await q(WS_COLS);
  if (r.error && missingCol(r.error)) r = await q(WS_COLS_055);
  if (r.error && missingCol(r.error)) r = await q(WS_COLS_054);
  if (r.error && missingCol(r.error)) r = await q(WS_COLS_053);
  if (r.error && missingCol(r.error)) {
    r = await q(WS_COLS_052);
    if (!r.error) r.data = (r.data || []).map((w) => ({ ...w, agents_on: true, agents_note: null }));
  }
  if (r.error) throw r.error;
  return r.data || [];
}

// ── The room's look (migration 054) ─────────────────────────────────────
const BRANDS = Object.freeze({ campaign: "The campaign's name only", toj: "TOJ x the campaign" });
// Dark text sits on the accent, so it has to be light enough to read.
function luminance(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function reelOk(u) {
  try {
    const x = new URL(String(u));
    return x.protocol === "https:" && !x.username && !x.password && String(u).length <= 500;
  } catch {
    return false;
  }
}
function themeInput(body, ws) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const out = {};
  const brand = b.brand || "campaign";
  if (!BRANDS[brand]) return { error: "invalid_brand" };
  // Pylon's people never see TOJ: a room that shows Pylon stops keeps the campaign's name.
  if (brand === "toj" && ws && (ws.feeds || []).includes("pylon_events")) return { error: "pylon_campaign_name_only" };
  out.brand = brand;
  if (b.accent) {
    const a = String(b.accent).trim().toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(a)) return { error: "invalid_accent" };
    if (luminance(a) < 0.18) return { error: "accent_too_dark" };
    out.accent = a;
  }
  if (b.headline) out.headline = text(b.headline, 80) || undefined;
  if (b.reel_url) {
    if (!reelOk(b.reel_url)) return { error: "invalid_reel" };
    out.reel_url = String(b.reel_url).trim();
  }
  Object.keys(out).forEach((k) => out[k] === undefined && delete out[k]);
  return { value: out };
}
function viewTheme(t) {
  const x = t && typeof t === "object" && !Array.isArray(t) ? t : {};
  return {
    brand: BRANDS[x.brand] ? x.brand : "campaign",
    accent: /^#[0-9a-f]{6}$/.test(x.accent || "") ? x.accent : null,
    headline: typeof x.headline === "string" ? x.headline.slice(0, 80) : null,
    reel_url: reelOk(x.reel_url) ? x.reel_url : null,
  };
}
async function access(sb, req) {
  const email = emailOf(req);
  if (!email) return { email, owner: false, list: [] };
  const owner = isStaff(req);
  if (owner) {
    const data = await workspacesWhere(sb, null);
    return { email, owner, list: data.map((w) => ({ ...w, role: "owner" })) };
  }
  const { data: rows, error } = await sb.from("workspace_members").select("workspace,role").eq("email", email).eq("status", "active");
  if (error) throw error;
  if (!rows || !rows.length) return { email, owner, list: [] };
  const ws = await workspacesWhere(sb, rows.map((r) => r.workspace));
  const roleOf = new Map(rows.map((r) => [r.workspace, r.role]));
  // A paused workspace closes for its members; Kyron still sees it.
  return { email, owner, list: (ws || []).filter((w) => w.status === "active").map((w) => ({ ...w, role: roleOf.get(w.slug) })).sort((a, b) => a.name.localeCompare(b.name)) };
}
const canAct = (role) => role === "owner" || role === "lead" || role === "member";

// ── Views ───────────────────────────────────────────────────────────────
function viewWorkspace(w) {
  return { slug: w.slug, name: w.name, kind: w.kind, kind_label: KINDS[w.kind] || w.kind, feeds: (w.feeds || []).filter((f) => FEEDS[f]), status: w.status, role: w.role || null, agents_on: w.agents_on === true, agents_note: w.role === "owner" ? w.agents_note || null : null, theme: viewTheme(w.theme), emails_on: w.emails_on === true, studio_on: w.studio_on === true };
}
function viewMember(m) {
  return { id: m.id, email: m.email, name: m.name || null, role: m.role, status: m.status, joined_at: m.joined_at };
}
function viewInvite(i) {
  return { id: i.id, email: i.email, name: i.name || null, role: i.role, expires_at: i.expires_at, used_at: i.used_at || null, revoked_at: i.revoked_at || null, created_at: i.created_at };
}
function viewRun(r, now = Date.now()) {
  const stale = r.status === "running" && now - new Date(r.started_at).getTime() > RUN_STALE_MIN * 60 * 1000;
  return { id: r.id, kind: r.kind, section: r.section || null, status: stale ? "failed" : r.status, note: stale ? "Cut off before it finished. Run it again." : r.note || null, kit_id: r.kit_id || null, requested_by: r.requested_by || null, started_at: r.started_at, finished_at: r.finished_at || null };
}
function viewKit(k) {
  return { id: k.id, version: k.version, status: k.status, kit: k.kit, issues: k.issues || [], model: k.model || null, requested_by: k.requested_by || null, approved_by: k.approved_by || null, approved_at: k.approved_at || null, created_at: k.created_at };
}

// A new workspace from Kyron: { slug, name, kind, feeds }.
function workspaceInput(body, { partial = false } = {}) {
  const b = body && typeof body === "object" ? body : {};
  const out = {};
  if (!partial || b.slug !== undefined) {
    const slug = String(b.slug || "").trim().toLowerCase();
    if (!SLUG_RE.test(slug)) return { error: "invalid_slug" };
    out.slug = slug;
  }
  if (!partial || b.name !== undefined) {
    const name = clean(b.name, 80);
    if (!name) return { error: "name_required" };
    out.name = name;
  }
  if (b.kind !== undefined || !partial) {
    const kind = b.kind || "client";
    if (!KINDS[kind]) return { error: "invalid_kind" };
    out.kind = kind;
  }
  if (b.feeds !== undefined) {
    if (!Array.isArray(b.feeds) || !b.feeds.every((f) => FEEDS[f])) return { error: "invalid_feeds" };
    out.feeds = [...new Set(b.feeds)];
  }
  if (b.status !== undefined) {
    if (!["active", "paused"].includes(b.status)) return { error: "invalid_status" };
    out.status = b.status;
  }
  return { value: out };
}
function inviteInput(body) {
  const b = body && typeof body === "object" ? body : {};
  const email = String(b.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 200) return { error: "invalid_email" };
  const role = b.role || "member";
  if (!ROLES.includes(role)) return { error: "invalid_role" };
  return { value: { email, role, name: clean(b.name, 80) || null } };
}

// ── The room: tasks, requests, updates (migration 053) ─────────────────
// Every text is trimmed, capped and has contacts removed before it's saved.
const SIDES = Object.freeze({ partner: "Their side", toj: "Kyron's side" });
const TASK_STATUSES = Object.freeze(["open", "done", "dropped"]);
const text = (v, max) => scrub(clean(v, max));
const longText = (v, max) => scrub(String(v == null ? "" : v).replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim()).slice(0, max);
function realDay(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ""))) return false;
  const d = new Date(s + "T12:00:00Z");
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}
function addDays(ymd, n) {
  const d = new Date(ymd + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// A task from either side: { title, detail?, side, owner_name?, due?, status? }.
function taskInput(body, { partial = false } = {}) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const out = {};
  if (!partial || b.title !== undefined) {
    const title = text(b.title, 160);
    if (!title) return { error: "title_required" };
    out.title = title;
  }
  if (b.detail !== undefined) out.detail = longText(b.detail, 600) || null;
  if (!partial || b.side !== undefined) {
    const side = b.side || "partner";
    if (!SIDES[side]) return { error: "invalid_side" };
    out.side = side;
  }
  if (b.owner_name !== undefined) out.owner_name = text(b.owner_name, 80) || null;
  if (b.due !== undefined) {
    if (b.due === null || b.due === "") out.due = null;
    else if (!realDay(b.due)) return { error: "invalid_due" };
    else out.due = b.due;
  }
  if (b.status !== undefined) {
    if (!partial || !TASK_STATUSES.includes(b.status)) return { error: "invalid_status" };
    out.status = b.status;
  }
  return { value: out };
}

// A request to Kyron: { title, detail? }.
function requestInput(body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const title = text(b.title, 160);
  if (!title) return { error: "title_required" };
  return { value: { title, detail: longText(b.detail, 1500) || null } };
}

// A note to the room, or a comment on one task or request.
function noteInput(body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const words = longText(b.body, 2000);
  if (!words) return { error: "note_required" };
  const task_id = b.task_id ? String(b.task_id) : null;
  const request_id = b.request_id ? String(b.request_id) : null;
  if (task_id && request_id) return { error: "one_thread_only" };
  return { value: { body: words, task_id, request_id } };
}

// An approved kit, as plan-board tasks: its checklist (a step in week n is
// due at the end of that week) and its calendar's pieces. A step for Kyron,
// TOJ or an agent goes on Kyron's side; the rest on the partner's, because
// the kit is written for the people running the campaign and they post.
function tasksFromKit(kit, startDay) {
  const k = kit && typeof kit === "object" ? kit : {};
  const out = [];
  const weekEnd = (w) => addDays(startDay, Math.max(1, Math.min(12, Number(w) || 1)) * 7 - 1);
  (Array.isArray(k.checklist) ? k.checklist : []).slice(0, 20).forEach((c, i) => {
    const title = text(c && c.step, 160);
    if (!title) return;
    const who = text(c && c.who, 80);
    out.push({ kit_ref: "checklist:" + i, title, side: /\b(kyron|toj|agents?)\b/i.test(who) ? "toj" : "partner", owner_name: who && !/^you$/i.test(who) ? who : null, due: weekEnd(c && c.week) });
  });
  (Array.isArray(k.calendar) ? k.calendar : []).slice(0, 12).forEach((w, i) => {
    (Array.isArray(w && w.pieces) ? w.pieces : []).slice(0, 5).forEach((p, j) => {
      const what = text(p && p.what, 140);
      if (!what) return;
      const channel = text(p && p.channel, 40);
      out.push({ kit_ref: "calendar:" + i + ":" + j, title: (channel ? channel + ": " : "") + what, side: "partner", owner_name: null, due: weekEnd(w && w.week) });
    });
  });
  return out.map((t) => ({ ...t, title: t.title.slice(0, 160), detail: t.kit_ref.startsWith("calendar") ? "From the kit's week-by-week plan. The draft is on the Kit tab." : "From the kit's checklist." }));
}

// ── The campaign's numbers (055) ────────────────────────────────────────
// Typed in by the room: a short label and a count, maybe a goal. No names.
function numberInput(body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const label = text(b.label, 40);
  if (!label) return { error: "label_required" };
  const num = (v) => {
    if (v === undefined || v === null || v === "") return null;
    const n = Number(String(v).replace(/[,\s$]/g, ""));
    return Number.isFinite(n) ? n : NaN;
  };
  const value = num(b.value), goal = num(b.goal);
  if (value === null || Number.isNaN(value) || value < 0 || value >= 1e12) return { error: "invalid_value" };
  if (Number.isNaN(goal) || (goal !== null && (goal <= 0 || goal >= 1e12))) return { error: "invalid_goal" };
  return { value: { label, value, goal } };
}
// The latest reading of each label that hasn't been taken off.
// The newest of each number, in the order the room first added them, so a
// number keeps its place on Home as it's updated.
function latestNumbers(rows) {
  const seen = new Map(), first = new Map();
  for (const r of (rows || []).slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))) {
    const key = String(r.label).toLowerCase();
    if (!seen.has(key)) seen.set(key, r);
    first.set(key, String(r.created_at));
  }
  const at = (r) => first.get(String(r.label).toLowerCase());
  return [...seen.values()].filter((r) => !r.retired && r.value !== null).sort((a, b) => at(a).localeCompare(at(b)) || String(a.label).localeCompare(String(b.label))).map((r) => ({ label: r.label, value: Number(r.value), goal: r.goal === null || r.goal === undefined ? null : Number(r.goal), as_of: r.created_at, source: "typed" }));
}
// Numbers the app already has for a room, from its feeds (counts only).
function feedNumbers(feeds, today) {
  const out = [];
  const short = (d) => { const x = new Date(String(d) + "T12:00:00Z"); return isNaN(x) ? "" : x.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }); };
  const stl = feeds && feeds.stl_retreats;
  if (stl && Array.isArray(stl.retreats)) {
    const next = stl.retreats.filter((r) => r && r.date && r.date >= today).sort((a, b) => String(a.date).localeCompare(String(b.date)))[0];
    if (next) out.push({ label: "Registered for " + [next.city, short(next.date)].filter(Boolean).join(", "), value: Number(next.registered) || 0, goal: Number(next.cap) > 0 ? Number(next.cap) : null, source: "app" });
    if (typeof stl.posts_live === "number") out.push({ label: "Posts live", value: stl.posts_live, goal: null, source: "app" });
  }
  const py = feeds && feeds.pylon_events;
  if (Array.isArray(py)) {
    const ahead = py.filter((e) => e && e.starts_on && e.starts_on >= today).sort((a, b) => String(a.starts_on).localeCompare(String(b.starts_on)));
    out.push({ label: "Stops in the next 120 days", value: ahead.length, goal: null, source: "app" });
    const past = py.filter((e) => e && e.starts_on && e.starts_on < today && Number(e.required) > 0).sort((a, b) => String(b.starts_on).localeCompare(String(a.starts_on)))[0];
    if (past) out.push({ label: "Delivered, " + [past.city, short(past.starts_on)].filter(Boolean).join(", "), value: Number(past.delivered) || 0, goal: Number(past.required), source: "app" });
  }
  const bk = feeds && feeds.sm_bookings;
  if (bk && typeof bk.next_60_days === "number") out.push({ label: "Bookings in the next 60 days", value: bk.next_60_days, goal: null, source: "app" });
  return out;
}

function viewTask(t, today) {
  return {
    id: t.id, title: t.title, detail: t.detail || null, side: t.side, owner_name: t.owner_name || null, due: t.due || null,
    status: t.status, source: t.source, kit_id: t.kit_id || null, note: t.note || null,
    overdue: t.status === "open" && !!t.due && !!today && t.due < today,
    created_at: t.created_at, updated_at: t.updated_at || null, done_at: t.done_at || null,
  };
}
function viewRequest(r) {
  return { id: r.id, title: r.title, detail: r.detail || null, status: r.status, raised_at: r.raised_at, answered_at: r.answered_at || null, closed_at: r.closed_at || null };
}
function viewUpdate(u) {
  return { id: u.id, kind: u.kind, body: u.body, task_id: u.task_id || null, request_id: u.request_id || null, created_at: u.created_at };
}

module.exports = {
  SLUG_RE,
  ROLES,
  KINDS,
  FEEDS,
  INTAKE,
  REQUIRED,
  INVITE_DAYS,
  RUNS_PER_DAY,
  RUN_STALE_MIN,
  clean,
  emailOf,
  scrub,
  intakeInput,
  missing,
  access,
  canAct,
  viewWorkspace,
  viewMember,
  viewInvite,
  viewRun,
  viewKit,
  workspaceInput,
  inviteInput,
  SIDES,
  numberInput,
  latestNumbers,
  feedNumbers,
  BRANDS,
  themeInput,
  viewTheme,
  realDay,
  addDays,
  taskInput,
  requestInput,
  noteInput,
  tasksFromKit,
  viewTask,
  viewRequest,
  viewUpdate,
};
