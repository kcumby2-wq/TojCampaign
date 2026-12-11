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
const DECISIONS = Object.freeze(["yes", "no", "park", "back", "done", "change"]);
const OPEN = Object.freeze(["waiting", "approved", "held"]);
const SORTS = Object.freeze(["fire", "decision", "batch", "keys", "fyi"]);
const TOP = 5; // decisions shown first, as in the morning brief
const NOTE_MAX = 600;
const PARK_DAYS = 7; // a park with no date
const PARK_MAX_DAYS = 90;
const STALE_HOURS = 26; // the copy should be at most a night old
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
  return { id: d.id, decision: d.decision, note: d.note || null, until: d.until || null, decided_at: d.decided_at, taken_at: d.taken_at || null, taken_result: d.taken_result || null, withdrawn: !!d.withdrawn_at };
}
function viewItem(r, open) {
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
    // Kyron's tap the agents haven't carried over yet.
    pending: viewDecision(open || null),
  };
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
