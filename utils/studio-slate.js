// The Slate in the Creative Studio (migration 061, routes/studio-slate.js,
// docs/studio-slate.md): what a piece, a setting and a consent mark may hold,
// and who may change which part. No database here.
//
// The rules it keeps:
//   - Kyron's answer is Kyron's. An agent can add a piece, say what its check
//     found and say when it went up, never answer for him or mark consent.
//   - Nothing is scheduled or posted without his yes on that piece.
//   - A piece whose check asks for a fix takes a second yes.
//   - Every text is capped and has emails and phone numbers removed.

"use strict";

const W = require("./workspaces");
const P = require("./studio-pick");

const BUCKET = "slate-media";
const URL_SECONDS = 3600; // how long a picture's link lasts
const LANES = Object.freeze(["Sky's the Limit", "Pylon", "Subject Medias", "TOJ", "Agency"]);
// The client room each lane belongs to.
const ROOM_OF = Object.freeze({ "Sky's the Limit": "skys-the-limit", Pylon: "pylon", "Subject Medias": "toj", TOJ: "toj", Agency: "toj" });
const QUOTA_MAX = 30;
const CONSENT = Object.freeze({ cleared: "Consent on file", no_athletes: "No athletes", not_cleared: "Not cleared", unknown: "Not marked" });
const OK_CONSENT = ["cleared", "no_athletes"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/;
const idOk = (v) => ID_RE.test(String(v || ""));
const TYPES = Object.freeze({ "image/jpeg": ["image", "jpg"], "image/png": ["image", "png"], "video/mp4": ["video", "mp4"] });
const MAX_FILE = 50 * 1024 * 1024;

const STATUS = Object.freeze({
  review: "Waiting for you", approved: "Yes", changes: "Change asked for", rejected: "No",
  scheduled: "Scheduled", pull_requested: "Being pulled", pulled: "Pulled", failed: "Didn't post",
  posted: "Posted", blocked: "Held back", superseded: "Replaced",
});
// What an agent may say about a piece it hasn't sent before, and about one it has.
const AGENT_NEW = ["review", "blocked"];
const AGENT_MOVES = Object.freeze({
  review: ["blocked", "superseded"],
  blocked: ["review", "superseded"],
  changes: ["superseded"],
  rejected: ["superseded"],
  approved: ["scheduled", "failed", "posted"],
  scheduled: ["posted", "failed", "pulled"],
  pull_requested: ["pulled", "posted"],
  failed: ["scheduled", "posted"],
  pulled: [], posted: [], superseded: [],
});
// Kyron can change his answer until the piece is with the publisher.
const ANSWERABLE = ["review", "approved", "changes", "rejected", "pulled", "failed"];
const QUEUED = ["approved", "scheduled", "pull_requested", "pulled", "failed"];
const ANSWERS = Object.freeze({ yes: "approved", change: "changes", no: "rejected" });

const obj = (b) => (b && typeof b === "object" && !Array.isArray(b) ? b : {});
const text = (v, max) => W.scrub(W.clean(v, max)).slice(0, max) || null;
const longText = (v, max) => W.scrub(String(v == null ? "" : v).replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim()).slice(0, max) || null;
const list = (v, n, max) => (Array.isArray(v) ? v : []).map((x) => text(x, max)).filter(Boolean).slice(0, n);
const lane = (v) => { const s = String(v || "").replace(/[‘’]/g, "'").trim(); return LANES.includes(s) ? s : null; };
const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) && !Number.isNaN(Date.parse(v + "T12:00:00Z")) ? String(v) : null);
const when = (v) => { if (v == null || v === "") return null; const t = typeof v === "number" ? v : Date.parse(v); return Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : null; };
function httpsUrl(v) {
  try { const u = new URL(String(v || "")); return u.protocol === "https:" && !u.username && !u.password && u.href.length <= 500 ? u.href : null; } catch { return null; }
}

// ── A piece from an agent ───────────────────────────────────────────────
// files: what it will upload, in order: [{ type, bytes }]. Its answer, its
// yes and its consent marks are not here to send.
function pieceInput(body) {
  const b = obj(body);
  if (!idOk(b.id)) return { error: "invalid_id" };
  const l = lane(b.lane), d = day(b.day), title = text(b.title, 160);
  if (!l) return { error: "invalid_lane" };
  if (!d) return { error: "invalid_day" };
  if (!title) return { error: "title_required" };
  const n = Number(b.n), check = ["pass", "fix", "blocked"].includes(b.check) ? b.check : "fix";
  const status = b.status === undefined ? "review" : b.status;
  if (!STATUS[status]) return { error: "invalid_status" };
  if (b.replaces != null && !idOk(b.replaces)) return { error: "invalid_id" };
  const files = [];
  for (const f of Array.isArray(b.files) ? b.files : []) {
    const t = TYPES[obj(f).type], bytes = Number(obj(f).bytes);
    if (!t || !Number.isInteger(bytes) || bytes <= 0 || bytes > MAX_FILE) return { error: "invalid_file" };
    files.push({ k: `slate/${b.id}/${String(files.length + 1).padStart(2, "0")}.${t[1]}`, t: t[0], b: bytes });
  }
  if (files.length > 20) return { error: "invalid_file" };
  return {
    value: {
      id: b.id, day: d, n: Number.isInteger(n) && n >= 0 && n <= 999 ? n : null, lane: l,
      format: text(b.format, 40), aspect: ["4:5", "9:16", "16:9", "1:1"].includes(b.aspect) ? b.aspect : null,
      title, hook: text(b.hook, 200), thumb_text: text(b.thumb_text, 120), caption: longText(b.caption, 2200),
      hashtags: list(b.hashtags, 30, 60), platforms: list(b.platforms, 8, 40), account: text(b.account, 80),
      check_state: check, check_notes: longText(b.check_notes, 1000), consent: text(b.consent, 40),
      block: status === "blocked" ? text(b.block, 300) || "Needs a decision" : null, master: text(b.master, 300),
      made_at: when(b.made_at), replaces: b.replaces || null,
      ...(b.taste === undefined ? {} : tasteInput(b)),
    },
    status, files,
    news: {
      publish_at: when(b.publish_at), accounts: list(b.accounts, 8, 80), schedule_note: text(b.schedule_note, 300), posted_at: when(b.posted_at),
      posts: (Array.isArray(b.posts) ? b.posts : []).map((p) => ({ platform: text(obj(p).platform, 40) || "Post", url: httpsUrl(obj(p).url) })).filter((p) => p.url).slice(0, 20),
    },
  };
}
// The creative read (migration 062): it sets the order pieces reach him in,
// and nothing else.
function tasteInput(v) {
  const b = obj(v), n = Number(b.taste), ok = b.taste != null && b.taste !== "" && Number.isInteger(n) && n >= 0 && n <= 100;
  return { taste: ok ? n : null, taste_why: ok ? text(b.taste_why, 200) : null };
}
// Where an agent may take a piece from here, or null. Never to an answer.
function agentMove(from, to) {
  if (!from) return AGENT_NEW.includes(to) ? to : null;
  if (from === to) return to;
  return (AGENT_MOVES[from] || []).includes(to) ? to : null;
}

// ── Kyron's answer ──────────────────────────────────────────────────────
function answerInput(body, row) {
  const b = obj(body), note = longText(b.note, 1000), from = row.status;
  // Pulling a post back, before it's up.
  if (b.answer === "pull") return from === "scheduled" ? { value: { status: "pull_requested" } } : { error: "too_late" };
  if (b.answer === "keep") return from === "pull_requested" && row.publish_at ? { value: { status: "scheduled" } } : { error: "too_late" };
  if (!ANSWERABLE.includes(from)) return { error: "too_late" };
  if (b.answer !== "undo" && !ANSWERS[b.answer]) return { error: "invalid_answer" };
  if (b.answer === "change" && !note) return { error: "say_what_to_change" };
  if (b.answer === "yes" && row.check_state !== "pass" && b.sure !== true) return { error: "has_fix_note" };
  // The publisher already has this yes: taking it back means pulling it.
  if (from === "approved" && row.read_at && b.answer !== "yes") return { value: { status: "pull_requested", note: note || row.note || null } };
  if (b.answer === "undo") return { value: { status: "review", answered_at: null, answered_by: null, yes_at: null, note } };
  return { value: { status: ANSWERS[b.answer], note } };
}

// One yes for the pieces he has in front of him. Each is still his yes on that
// piece: the ones that can't take a plain yes are left alone and named.
const SHEET_MAX = 12;
function sheetInput(v) {
  const b = obj(v), ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(String))];
  if (!["yes", "undo"].includes(b.answer)) return { error: "invalid_answer" };
  if (!ids.length || ids.length > SHEET_MAX || !ids.every(idOk)) return { error: "pick_pieces" };
  return { value: { ids, answer: b.answer } };
}

// ── Settings ────────────────────────────────────────────────────────────
// How many a day for each lane, and how much of it comes to him
// (utils/studio-pick.js). A dial that isn't sent keeps what it was.
function quotaInput(v, was) {
  const b = obj(v), lanes = {};
  for (const l of LANES) {
    const n = Number(b[l]);
    if (!Number.isInteger(n) || n < 0 || n > QUOTA_MAX) return { error: "invalid_quota" };
    lanes[l] = n;
  }
  const dials = P.dials(was);
  for (const [k, [low, high]] of Object.entries(P.LIMITS)) {
    if (b[k] === undefined) continue;
    const n = Number(b[k]);
    if (!Number.isInteger(n) || n < low || n > high) return { error: "invalid_dial" };
    dials[k] = n;
  }
  return { value: { lanes, total: LANES.reduce((a, l) => a + lanes[l], 0), ...dials } };
}
function postingInput(v, accounts) {
  const b = obj(v), known = new Set((accounts || []).map((a) => String(a.id))), lanes = {};
  for (const [id, l] of Object.entries(obj(b.lanes))) {
    if (!l) continue;
    if (!known.has(id)) return { error: "unknown_account" };
    if (!lane(l)) return { error: "invalid_lane" };
    lanes[id] = lane(l);
  }
  const yt = b.youtube_privacy || "", tk = obj(b.tiktok), per = Number(b.per_day);
  if (!["", "public", "private"].includes(yt)) return { error: "invalid_posting" };
  if (!["", "PUBLIC_TO_EVERYONE", "FOLLOWER_OF_CREATOR", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"].includes(tk.privacy || "")) return { error: "invalid_posting" };
  if (!Number.isInteger(per) || per < 1 || per > 10) return { error: "invalid_posting" };
  const windows = (Array.isArray(b.windows) ? b.windows : []).map((s) => String(s).trim()).filter(Boolean);
  // Inside quiet hours nothing goes up: 6 in the morning to 11 at night, Eastern.
  if (!windows.length || windows.length > 10 || windows.some((s) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(s) || s < "06:00" || s > "23:00")) return { error: "invalid_times" };
  return { value: { lanes, youtube_privacy: yt, tiktok: { privacy: tk.privacy || "", comments: tk.comments === true, music_ok: tk.music_ok === true }, per_day: per, windows: [...new Set(windows)].sort() } };
}
function accountsInput(v) {
  return (Array.isArray(obj(v).connected) ? v.connected : []).map((a) => ({ id: /^[A-Za-z0-9_.:-]{1,80}$/.test(String(obj(a).id || "")) ? String(a.id) : null, name: text(obj(a).name, 80), platform: String(obj(a).platform || "").toUpperCase().slice(0, 30), ok: obj(a).canPublish !== false })).filter((a) => a.id && a.platform).slice(0, 20);
}

// Where a yes on this piece leads: an account that posts it by itself, or
// Kyron's own hands. YouTube and TikTok take video, and wait for his settings.
function route(piece, posting, accounts) {
  const p = obj(posting), video = (piece.media || []).some((m) => m.t === "video");
  const mine = (accounts || []).filter((a) => obj(p.lanes)[a.id] === piece.lane);
  if (!mine.length) return { auto: false, why: "no_account" };
  for (const a of mine) {
    const name = a.platform === "YOUTUBE" ? "YouTube" : a.platform === "TIKTOK" ? "TikTok" : a.platform.charAt(0) + a.platform.slice(1).toLowerCase();
    if (!a.ok) continue;
    if (a.platform === "INSTAGRAM") return { auto: true, to: name, name: a.name };
    if (video && a.platform === "YOUTUBE" && p.youtube_privacy) return { auto: true, to: name, name: a.name };
    if (video && a.platform === "TIKTOK" && obj(p.tiktok).privacy && obj(p.tiktok).music_ok) return { auto: true, to: name, name: a.name };
  }
  return { auto: false, why: video ? "needs_settings" : "video_only" };
}

// ── A footage clip from an agent ────────────────────────────────────────
// Its consent comes along only when Kyron marked it: the first time, so his
// marks from the old slate move over. After that the Studio's mark wins.
function clipInput(body) {
  const b = obj(body), id = String(b.id || "").slice(0, 160), name = text(b.name, 200);
  if (!id || !name) return { error: "invalid_clip" };
  const s = Number(b.seconds), by = b.marked_by === "Kyron" && CONSENT[b.consent] && b.consent !== "unknown";
  return { value: { id, name, lane: lane(b.lane) || text(b.lane, 40), folder: text(b.folder, 200), shot_on: day(b.shot_on), seconds: Number.isFinite(s) && s > 0 ? Math.round(s * 10) / 10 : null }, mark: by ? { consent: b.consent, marked_by: "Kyron", marked_at: when(b.marked_at) } : null };
}
const consentInput = (body) => {
  const b = obj(body), ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(String))].filter((x) => x && x.length <= 160);
  if (!CONSENT[b.consent]) return { error: "invalid_consent" };
  if (!ids.length || ids.length > 500) return { error: "pick_clips" };
  return { value: { ids, consent: b.consent } };
};

function viewPiece(r, urls, posting, accounts) {
  return {
    id: r.id, day: r.day, n: r.n, lane: r.lane, room: ROOM_OF[r.lane], format: r.format, aspect: r.aspect, title: r.title, hook: r.hook, thumb_text: r.thumb_text,
    caption: r.caption, hashtags: r.hashtags || [], platforms: r.platforms || [], account: r.account, check: r.check_state, check_notes: r.check_notes, consent: r.consent,
    block: r.block, master: r.master, status: r.status, status_label: STATUS[r.status], note: r.note, answered_at: r.answered_at, read_at: r.read_at,
    publish_at: r.publish_at, accounts: r.accounts || [], schedule_note: r.schedule_note, posted_at: r.posted_at, posts: r.posts || [], replaces: r.replaces, taste: r.taste == null ? null : r.taste, taste_why: r.taste_why || null,
    media: (r.media || []).map((m) => ({ t: m.t, url: (urls && urls.get(m.k)) || null })), route: route(r, posting, accounts),
  };
}

module.exports = { BUCKET, URL_SECONDS, LANES, ROOM_OF, QUOTA_MAX, CONSENT, OK_CONSENT, STATUS, ANSWERABLE, QUEUED, SHEET_MAX, idOk, pieceInput, tasteInput, agentMove, answerInput, sheetInput, quotaInput, postingInput, accountsInput, clipInput, consentInput, route, viewPiece };
