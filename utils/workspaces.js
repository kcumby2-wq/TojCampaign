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
async function access(sb, req) {
  const email = emailOf(req);
  if (!email) return { email, owner: false, list: [] };
  const owner = isStaff(req);
  if (owner) {
    const { data, error } = await sb.from("workspaces").select("slug,name,kind,feeds,status").order("name");
    if (error) throw error;
    return { email, owner, list: (data || []).map((w) => ({ ...w, role: "owner" })) };
  }
  const { data: rows, error } = await sb.from("workspace_members").select("workspace,role").eq("email", email).eq("status", "active");
  if (error) throw error;
  if (!rows || !rows.length) return { email, owner, list: [] };
  const { data: ws, error: e2 } = await sb.from("workspaces").select("slug,name,kind,feeds,status").in("slug", rows.map((r) => r.workspace));
  if (e2) throw e2;
  const roleOf = new Map(rows.map((r) => [r.workspace, r.role]));
  // A paused workspace closes for its members; Kyron still sees it.
  return { email, owner, list: (ws || []).filter((w) => w.status === "active").map((w) => ({ ...w, role: roleOf.get(w.slug) })).sort((a, b) => a.name.localeCompare(b.name)) };
}
const canAct = (role) => role === "owner" || role === "lead" || role === "member";

// ── Views ───────────────────────────────────────────────────────────────
function viewWorkspace(w) {
  return { slug: w.slug, name: w.name, kind: w.kind, kind_label: KINDS[w.kind] || w.kind, feeds: (w.feeds || []).filter((f) => FEEDS[f]), status: w.status, role: w.role || null };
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
};
