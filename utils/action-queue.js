// The Action Queue's rules (routes/action-queue.js, migration 047): what a row
// looks like on the page, which decisions the page may make, and which
// autonomy settings it may change. Agents write items, results, the log and
// the brief straight to the database (docs/action-queue.md); the page only
// approves, declines or undoes, and changes the switches below.

const AREA_ORDER = ["TOJ Campaign", "Subject Medias", "Pylon / GFS", "Pylon", "Digital Scouts", "Creator Club", "GoHighLevel", "Company"];

// The switches the page shows. Other keys in the settings object (night shift,
// quiet hours and the like) are Kyron's to set through the Chief of Staff and
// pass through untouched.
const SETTINGS = Object.freeze([
  { key: "scoutFollowups", label: "Prepare Digital Scouts follow-ups", desc: "Rates due, red Checks, 30-day schools and weekly numbers, queued for you.", opts: ["tell", "off"] },
  { key: "draftReplies", label: "Draft email replies", desc: "Saved to your Gmail drafts. Nothing sends without your OK.", opts: ["tell", "off"] },
  { key: "ghlSync", label: "Keep GoHighLevel records in step with Airtable", desc: "Stage moves and tags only. Never settings, users or workflows.", opts: ["ask", "tell", "off"] },
  { key: "airtableTidy", label: "Tidy Airtable records", desc: "Missing links and empty flags. Never rates, paid dates or consent.", opts: ["ask", "tell", "off"] },
]);
const DEFAULTS = Object.freeze({ scoutFollowups: "tell", draftReplies: "tell", ghlSync: "ask", airtableTidy: "ask", moneyLimit: 200 });
const MONEY_LIMIT_MAX = 1000000;
const NOTE_MAX = 500;

const STATUSES = ["waiting", "approved", "declined", "done", "held", "failed"];

function ask(id) {
  return "ASK-" + id;
}

// A database row as the page reads it.
function toItem(r) {
  return {
    id: r.id,
    ask: ask(r.id),
    title: r.title,
    detail: r.detail || null,
    action: r.action || null,
    draft: r.draft || null,
    area: r.area || "Company",
    kind: r.kind || null,
    mode: r.mode === "always" ? "always" : "ask",
    chatYes: !!r.chat_yes,
    undoable: r.undoable === true ? true : r.undoable === false ? false : null,
    money: r.money || null,
    minor: !!r.minor,
    due: r.due || null,
    source: r.source || null,
    draftType: r.draft_type || null,
    approveLabel: r.approve_label || null,
    status: r.status,
    decidedAt: r.decided_at || null,
    decidedBy: r.decided_by || null,
    note: r.note || null,
    result: r.result || null,
    resultAt: r.result_at || null,
    createdBy: r.created_by || null,
    created: r.created_at,
    updated: r.updated_at || null,
  };
}

// One tap may approve a batch only of items that can be undone, touch no one
// under 18, move no money, need no chat yes and aren't the always-ask kind.
function canBulk(r) {
  return r.status === "waiting" && r.undoable === true && !r.minor && !r.money && !r.chat_yes && r.mode !== "always";
}

// What the page may do to an item, as a patch for the row, or why not.
//   waiting            -> approved | declined   (with an optional note)
//   approved|declined  -> waiting               (undo, until a result is in)
// Results (done, held, failed) belong to the agents.
function decision(row, body, who, now = new Date()) {
  const status = body && body.status;
  if (!["approved", "declined", "waiting"].includes(status)) return { error: "invalid_status", code: 400 };
  let note = body.note == null ? "" : body.note;
  if (typeof note !== "string") return { error: "invalid_note", code: 400 };
  note = note.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  if (note.length > NOTE_MAX) return { error: "note_too_long", code: 400 };
  if (status === "waiting") {
    if (!["approved", "declined"].includes(row.status) || row.result_at) return { error: "not_undoable", code: 409 };
    return { from: row.status, patch: { status: "waiting", decided_at: null, decided_by: null, note: null } };
  }
  if (row.status !== "waiting") return { error: "already_decided", code: 409 };
  return { from: "waiting", patch: { status, decided_at: now.toISOString(), decided_by: who, note: note || null } };
}

// The autonomy settings after the page's change: only the switches above and
// the money limit, each checked; everything else kept as it was.
function settingsAfter(current, body, who, now = new Date()) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "invalid_settings" };
  const next = { ...DEFAULTS, ...(current && typeof current === "object" ? current : {}) };
  let changed = 0;
  for (const s of SETTINGS) {
    if (!(s.key in body)) continue;
    if (!s.opts.includes(body[s.key])) return { error: "invalid_" + s.key };
    next[s.key] = body[s.key];
    changed += 1;
  }
  if ("moneyLimit" in body) {
    const v = body.moneyLimit;
    if (!Number.isInteger(v) || v < 0 || v > MONEY_LIMIT_MAX) return { error: "invalid_moneyLimit" };
    next.moneyLimit = v;
    changed += 1;
  }
  if (!changed) return { error: "nothing_to_change" };
  next.updatedAt = now.toISOString();
  next.updatedBy = who;
  return { value: next };
}

// The date in Eastern time, as YYYY-MM-DD (the log counts days this way).
function easternDay(d = new Date()) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d);
  const get = (t) => p.find((x) => x.type === t).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function addDays(day, n) {
  const d = new Date(day + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

module.exports = { AREA_ORDER, SETTINGS, DEFAULTS, STATUSES, NOTE_MAX, ask, toItem, canBulk, decision, settingsAfter, easternDay, addDays };
