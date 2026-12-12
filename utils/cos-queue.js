// Kyron's Action Queue in the TOJ app: the rules (migration 047; the API is
// routes/cos-queue.js, the notifications utils/cos-queue-worker.js, the
// screens public/app/queue.js, the agents' side docs/cos-queue.md).
//
// The queue is a copy the Chief of Staff runs write. Kyron's taps are
// decisions the next run carries back into the Action Queue. A tap records a
// decision; it never sends, spends, merges, deletes or touches consent by
// itself, and an item with chat_yes still needs "yes ASK-n" in chat.

"use strict";

const ASK_RE = /^ASK-[0-9]{1,5}$/;
const AREAS = Object.freeze(["TOJ Campaign", "Subject Medias", "Pylon / GFS", "Digital Scouts", "Creator Club", "GoHighLevel", "Sky's the Limit", "Company"]);
const DECISIONS = Object.freeze(["yes", "no", "park", "back", "done", "change"]);
const OPEN = Object.freeze(["waiting", "approved", "held"]);
const SORTS = Object.freeze(["fire", "decision", "batch", "keys", "fyi"]);
const TOP = 5; // decisions shown first, as in the morning brief
const NOTE_MAX = 600;
const PARK_DAYS = 7; // a park with no date
const PARK_MAX_DAYS = 90;
const STALE_HOURS = 26; // the copy should be at most a night old
const AGING_DAYS = 7; // an item that sits this long in its status gets flagged
const BATCH_MAX = 50; // items answered together at most
const MISSED_GRACE_MIN = 120; // a run that hasn't reported this long after its time missed
const EARLY_MIN = 15; // a run may start a little before its time

// The Chief of Staff runs, as their scheduled tasks are set (Eastern time).
// Keep in step with the tasks: the health strip and the missed-run alert
// read this. days: 0 Sunday .. 6 Saturday.
const WEEKDAYS = Object.freeze([1, 2, 3, 4, 5]);
const RUNS = Object.freeze([
  { run: "night", label: "Night shift", at: "03:13", days: Object.freeze([0, 1, 2, 3, 4, 5, 6]) },
  { run: "morning", label: "Morning brief", at: "07:35", days: WEEKDAYS },
  { run: "answers", label: "Answer run", at: "12:23", days: WEEKDAYS },
  { run: "friday", label: "Friday review", at: "14:35", days: Object.freeze([5]) },
  { run: "answers", label: "Answer run", at: "15:23", days: WEEKDAYS },
  { run: "evening", label: "Evening run", at: "17:37", days: WEEKDAYS },
]);
const RUN_KINDS = Object.freeze(["night", "morning", "answers", "evening", "friday", "chat"]);
const TZ = "America/New_York";
const QUIET_FROM = 23; // 11 PM
const QUIET_TO = 6; // 6 AM
// The Action Queue itself, for "open the full queue".
const FULL_URL = "https://claude.ai/artifact/MiSVBmxCy7U7CRPpk3a2Le";

// Hour and date in Kyron's time zone (Eastern), whatever the server's is.
function etParts(date) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const get = (t) => (parts.find((p) => p.type === t) || {}).value;
  return { date: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
}
function etDate(date = new Date()) {
  return etParts(date).date;
}
// The wall clock in Eastern time at an instant.
function etWall(date) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const get = (t) => Number((parts.find((p) => p.type === t) || {}).value);
  return { y: get("year"), m: get("month"), d: get("day"), h: get("hour"), mi: get("minute") };
}
// The instant of a wall-clock time in Eastern time, daylight saving included.
function etInstant(ymd, hhmm) {
  const [y, m, d] = ymd.split("-").map(Number);
  const [hh, mm] = hhmm.split(":").map(Number);
  const want = Date.UTC(y, m - 1, d, hh, mm);
  let t = want;
  for (let i = 0; i < 3; i++) {
    const w = etWall(new Date(t));
    const diff = want - Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi);
    if (!diff) break;
    t += diff;
  }
  return new Date(t);
}
const weekday = (ymd) => new Date(ymd + "T12:00:00Z").getUTCDay();

// The runs due between two instants, oldest first: [{ run, label, at: Date }].
function runsBetween(from, to) {
  const out = [];
  let day = addDays(etDate(from), -1);
  const last = etDate(to);
  while (day <= last) {
    for (const r of RUNS) {
      if (!r.days.includes(weekday(day))) continue;
      const at = etInstant(day, r.at);
      if (at > from && at <= to) out.push({ run: r.run, label: r.label, at });
    }
    day = addDays(day, 1);
  }
  return out.sort((a, b) => a.at - b.at);
}
// The next run after an instant: when an answer tapped now is carried over.
function nextRun(now = new Date()) {
  const soon = runsBetween(now, new Date(now.getTime() + 8 * 24 * 3600 * 1000));
  return soon[0] || null;
}
// The last run whose time is at least the grace period past: the one the
// missed-run check looks at.
function lastDueRun(now = new Date(), graceMin = MISSED_GRACE_MIN) {
  const until = new Date(now.getTime() - graceMin * 60 * 1000);
  const due = runsBetween(new Date(until.getTime() - 3 * 24 * 3600 * 1000), until);
  return due.length ? due[due.length - 1] : null;
}

// Quiet hours: 11 PM to 6 AM Eastern.
function quiet(date = new Date()) {
  const { hour } = etParts(date);
  return hour >= QUIET_FROM || hour < QUIET_TO;
}
// What may reach Kyron in quiet hours: a takedown or a minor's safety note.
// The Chief of Staff files both as Consent items (SOP v1.2).
function overnightOk(item) {
  return !!item && item.kind === "Consent";
}

function addDays(ymd, n) {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}
function realDate(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

// A tap: { decision, note?, until? } against the item it's for.
// Returns { error } or { value: { decision, note, until } }.
function decisionInput(body, item, today = etDate()) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const decision = typeof b.decision === "string" ? b.decision : "";
  if (!DECISIONS.includes(decision)) return { error: "invalid_decision" };
  if (!item || !OPEN.includes(item.status)) return { error: "item_closed" };
  if (decision === "back" && item.status !== "held") return { error: "not_parked" };
  let note = null;
  if (b.note != null) {
    if (typeof b.note !== "string") return { error: "invalid_note" };
    note = b.note.replace(/\s+/g, " ").trim() || null;
    if (note && note.length > NOTE_MAX) return { error: "note_too_long" };
  }
  if (decision === "change" && !note) return { error: "note_required" };
  let until = null;
  if (decision === "park") {
    if (b.until == null || b.until === "") until = addDays(today, PARK_DAYS);
    else if (!realDate(b.until) || b.until <= today || b.until > addDays(today, PARK_MAX_DAYS)) return { error: "invalid_until" };
    else until = b.until;
  } else if (b.until != null && b.until !== "") return { error: "invalid_until" };
  return { value: { decision, note, until } };
}

const num = (ask) => Number(String(ask).slice(4)) || 0;
function order(a, b) {
  const ra = a.rank == null ? 1e6 : a.rank, rb = b.rank == null ? 1e6 : b.rank;
  if (ra !== rb) return ra - rb;
  const da = a.due || "9999-12-31", db = b.due || "9999-12-31";
  if (da !== db) return da < db ? -1 : 1;
  return num(a.ask) - num(b.ask);
}

// What the app shows of an item, and of a tap.
function viewDecision(d) {
  if (!d) return null;
  return { id: d.id, decision: d.decision, note: d.note || null, until: d.until || null, decided_by: d.decided_by || null, decided_at: d.decided_at, taken_at: d.taken_at || null, taken_result: d.taken_result || null, withdrawn: !!d.withdrawn_at };
}

// ── Recording an answer (Kyron's screens and the workspaces) ─────────────
const DEC_COLS = "id,ask,decision,note,until,decided_by,decided_at,withdrawn_at,taken_at,taken_by,taken_result";
// The one answer on an item that no run has carried over yet.
async function openTap(sb, ask) {
  const { data, error } = await sb.from("cos_decisions").select(DEC_COLS).eq("ask", ask).is("taken_at", null).is("withdrawn_at", null).maybeSingle();
  return { data, error };
}
// Record one answer: a new one replaces the open tap no run has taken yet.
// Returns { decision }, { status, error } or { fail }.
async function recordDecision(sb, ask, value, email) {
  const row = { ...value, decided_by: email, decided_at: new Date().toISOString() };
  const cur = await openTap(sb, ask);
  if (cur.error) return { fail: cur.error };
  let saved;
  if (cur.data) {
    const { data, error } = await sb.from("cos_decisions").update(row).eq("id", cur.data.id).is("taken_at", null).is("withdrawn_at", null).select(DEC_COLS);
    if (error) return { fail: error };
    saved = data && data[0];
  }
  if (!saved) {
    const { data, error } = await sb.from("cos_decisions").insert({ ask, ...row }).select(DEC_COLS).single();
    // The same tap from two phones at once: the first one stands.
    if (error && error.code === "23505") return { status: 409, error: "tap_in_flight" };
    if (error) return { fail: error };
    saved = data;
  }
  return { decision: saved };
}
function viewItem(r, open, today = etDate()) {
  return {
    ask: r.ask,
    title: r.title,
    detail: r.detail || null,
    action: r.action || null,
    area: r.area,
    kind: r.kind || null,
    sort: SORTS.includes(r.sort) ? r.sort : "decision",
    rank: r.rank == null ? null : r.rank,
    status: r.status,
    chat_yes: !!r.chat_yes,
    undoable: r.undoable == null ? null : !!r.undoable,
    money: r.money || null,
    minor: !!r.minor,
    due: r.due || null,
    source_url: r.source_url || null,
    note: r.note || null,
    held_until: r.held_until || null,
    created_at: r.item_created_at || null,
    mode: r.mode || null,
    // Claude's recommendation, and the answer "Go with this" gives.
    pick: r.pick || null,
    pick_answer: r.pick && ["yes", "no", "change"].includes(r.pick_answer) ? r.pick_answer : null,
    // Who does the next step of an approved item, and by when.
    owner: r.owner || null,
    eta: r.eta || null,
    status_at: r.status_at || null,
    // An agent's suggestion of the workspace this item belongs to (052).
    share_with: r.share_with || null,
    days: daysIn(r, today),
    flags: flags(r, today),
    // "yes ASK-n" ready to send in Claude, for an item that needs it.
    chat_url: r.chat_yes ? chatUrl(r.ask) : null,
    // Kyron's tap the agents haven't carried over yet.
    pending: viewDecision(open || null),
  };
}

// What the screens flag on an open item: late, old in its status, approved
// with nobody on it, or no date at all.
function flags(r, today = etDate()) {
  const out = [];
  if (!OPEN.includes(r.status)) return out;
  const since = r.status_at || r.item_created_at;
  const days = since ? Math.floor((Date.parse(today + "T12:00:00Z") - Date.parse(etDate(new Date(since)) + "T12:00:00Z")) / 86400000) : null;
  if (r.due && r.due < today && r.status !== "held") out.push("overdue");
  if (r.status === "approved" && r.eta && r.eta < today) out.push("late");
  if (days != null && days >= AGING_DAYS && r.status !== "held") out.push(r.status === "approved" ? "approved_long" : "waiting_long");
  if (r.status === "approved" && !r.owner) out.push("no_owner");
  if (r.status !== "held" && !r.due && !(r.status === "approved" && r.eta)) out.push("no_date");
  return out;
}
function daysIn(r, today = etDate()) {
  const since = r && (r.status_at || r.item_created_at);
  if (!since) return null;
  return Math.max(0, Math.floor((Date.parse(today + "T12:00:00Z") - Date.parse(etDate(new Date(since)) + "T12:00:00Z")) / 86400000));
}

// A new chat in Claude with "yes ASK-n" filled in. Kyron still presses send,
// so the chat yes stays his own.
function chatUrl(ask) {
  return "https://claude.ai/new?q=" + encodeURIComponent("yes " + ask);
}

// The screen's sections. Parked items sit apart whatever their sort; an item
// approved on the page or here that still needs "yes ASK-n" in chat goes to
// the top of its section.
function group(items) {
  const g = { fires: [], decisions: [], more: [], keys: [], batch: [], parked: [], fyi: [] };
  const ready = (x) => (x.status === "approved" && x.chat_yes ? 0 : 1);
  const sorted = [...items].sort((a, b) => ready(a) - ready(b) || order(a, b));
  const decisions = [];
  for (const x of sorted) {
    if (x.status === "held") g.parked.push(x);
    else if (x.sort === "fire") g.fires.push(x);
    else if (x.sort === "keys") g.keys.push(x);
    else if (x.sort === "batch") g.batch.push(x);
    else if (x.sort === "fyi") g.fyi.push(x);
    else decisions.push(x);
  }
  g.decisions = decisions.slice(0, TOP);
  g.more = decisions.slice(TOP);
  return g;
}

// "Go with this": Claude's pick as Kyron's answer. Returns the body for
// decisionInput, or { error }.
function pickBody(item) {
  if (!item || !item.pick || !["yes", "no", "change"].includes(item.pick_answer)) return { error: "no_pick" };
  const pick = String(item.pick).replace(/\s+/g, " ").trim();
  if (item.pick_answer === "change") return { body: { decision: "change", note: pick.slice(0, NOTE_MAX) } };
  return { body: { decision: item.pick_answer, note: ("Went with Claude's pick: " + pick).slice(0, NOTE_MAX) } };
}

// Several items answered at once (the Friday batch): { asks, decision, until? }.
const BATCH_DECISIONS = Object.freeze(["yes", "no", "park"]);
function batchInput(body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  if (!Array.isArray(b.asks) || !b.asks.length) return { error: "no_items" };
  const asks = [...new Set(b.asks.map((a) => String(a)))];
  if (asks.length > BATCH_MAX) return { error: "too_many" };
  if (!asks.every((a) => ASK_RE.test(a))) return { error: "not_found" };
  if (!BATCH_DECISIONS.includes(b.decision)) return { error: "invalid_decision" };
  return { value: { asks, body: { decision: b.decision, until: b.until, note: b.note } } };
}

// Who may answer. Everyone on ADMIN_EMAILS sees the queue; only Kyron's
// answers count. COS_DECIDERS (comma-separated emails) names who decides;
// unset, the owner account does (users.role 'admin': the account made before
// staff roles existed). Anyone added later as staff gets 'staff' and sees the
// queue without answering it.
function deciders() {
  return new Set(String(process.env.COS_DECIDERS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
}
function canDecide(email, role) {
  const e = String(email || "").trim().toLowerCase();
  if (!e) return false;
  const list = deciders();
  if (list.size) return list.has(e);
  return role === "admin";
}

// Each due run's state, for the health strip and the missed-run alert.
//   due        runsBetween(...) entries
//   reports    cos_runs rows (newest first is fine)
//   lastCopy   the newest synced_at in cos_queue, or null
// State: ok, failed, missed (noted by the server), late (past the grace with
// no report and no copy since), running (inside the grace), copied (no
// report, but the queue was copied since: before the runs report).
function runStates(due, reports, lastCopy, now = new Date(), graceMin = MISSED_GRACE_MIN) {
  const copyAt = lastCopy ? new Date(lastCopy).getTime() : 0;
  const early = EARLY_MIN * 60 * 1000;
  return due.map((d, i) => {
    const from = d.at.getTime() - early;
    // A run's report comes before the next run of the same kind is due.
    const later = due.slice(i + 1).find((x) => x.run === d.run);
    const until = Math.min(d.at.getTime() + 12 * 3600 * 1000, later ? later.at.getTime() - early : Infinity);
    const t = (r) => new Date(r.started_at).getTime();
    const mine = (reports || []).filter((r) => r.run === d.run && t(r) >= from && t(r) < until).sort((a, b) => t(a) - t(b));
    const report = mine.find((r) => !r.missed) || null;
    const missed = mine.find((r) => r.missed) || null;
    let state;
    if (report) state = report.ok ? "ok" : "failed";
    else if (missed) state = "missed";
    else if (copyAt >= from) state = "copied";
    else if (now.getTime() - d.at.getTime() < graceMin * 60 * 1000) state = "running";
    else state = "late";
    return { run: d.run, label: d.label, at: d.at.toISOString(), state, report: report ? viewRun(report) : null };
  });
}
function viewRun(r) {
  return { run: r.run, started_at: r.started_at, finished_at: r.finished_at, ok: !!r.ok, carried: r.carried || 0, copied: r.copied || 0, skipped: r.skipped || 0, note: r.note || null, missed: !!r.missed };
}
const RUN_LABEL = Object.freeze({ night: "night shift", morning: "morning brief", answers: "answer run", evening: "evening run", friday: "Friday review", chat: "chat run" });
// The phone notification about a run that failed or didn't run: counts and
// fixed words only.
function runPushPayload(kind, run, id) {
  const name = RUN_LABEL[run] || "Chief of Staff run";
  return {
    title: "TOJ · Action Queue",
    body: kind === "missed" ? "The " + name + " didn't run. Your answers may wait, and the copy may be old." : "The " + name + " reported a problem. Details are on the admin page.",
    url: "/app/#queue",
    tag: "cos-run-" + id,
  };
}

// The phone notification about a fire: the item's number and area only.
function pushPayload(item) {
  return {
    title: "TOJ · Action Queue",
    body: (item.kind === "Consent" ? "A consent item needs you: " : "A fire needs you: ") + item.ask + " (" + item.area + ").",
    url: "/app/#queue-item/" + item.ask,
    tag: "cos-" + item.ask,
  };
}

module.exports = {
  ASK_RE,
  DEC_COLS,
  openTap,
  recordDecision,
  AREAS,
  RUNS,
  RUN_KINDS,
  AGING_DAYS,
  BATCH_MAX,
  MISSED_GRACE_MIN,
  etInstant,
  runsBetween,
  nextRun,
  lastDueRun,
  flags,
  chatUrl,
  pickBody,
  batchInput,
  deciders,
  canDecide,
  runStates,
  viewRun,
  runPushPayload,
  DECISIONS,
  OPEN,
  SORTS,
  TOP,
  NOTE_MAX,
  PARK_DAYS,
  PARK_MAX_DAYS,
  STALE_HOURS,
  FULL_URL,
  etDate,
  quiet,
  overnightOk,
  addDays,
  decisionInput,
  viewItem,
  viewDecision,
  group,
  pushPayload,
};
