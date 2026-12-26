// The Studio in a client room (migration 059, routes/workspace-studio.js,
// docs/workspaces.md): what a review, a shoot, a board item and a lesson may
// hold, what each may do next, and how each is shown. No database here.
//
// The rules it keeps:
//   - Two yeses before anything goes out: the room's and Kyron's, in either order.
//   - Consent comes before cutting.
//   - Footage arrives as a Dropbox or Drive link, never as a file.
//   - Every text is capped and has emails and phone numbers removed.

"use strict";

const W = require("./workspaces");
const { bannedIn } = require("./os");

const BUCKET = "room-videos";
const URL_SECONDS = 3600; // how long a watch link lasts
const maxMb = () => {
  const n = Number(process.env.ROOM_VIDEO_MAX_MB);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 200) : 50; // Supabase's free plan stops at 50
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const idOk = (v) => UUID_RE.test(String(v || ""));
const videoKey = (slug, id) => `rooms/${slug}/${id}.mp4`;

const text = (v, max) => W.scrub(W.clean(v, max)).slice(0, max);
const longText = (v, max) => W.scrub(String(v == null ? "" : v).replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim()).slice(0, max);
const obj = (b) => (b && typeof b === "object" && !Array.isArray(b) ? b : {});

// An https address with no sign-in in it. hosts: only these, or their subdomains.
function httpsUrl(v, hosts) {
  const s = String(v == null ? "" : v).trim();
  if (!s || s.length > 500) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    if (hosts && !hosts.some((h) => u.hostname === h || u.hostname.endsWith("." + h))) return null;
    return u.href.length <= 500 ? u.href : null;
  } catch {
    return null;
  }
}
const FOOTAGE_HOSTS = ["dropbox.com", "drive.google.com"];

// ── Review ──────────────────────────────────────────────────────────────
const REVIEW_STATUS = Object.freeze({
  review: "Waiting on the room",
  approved: "Waiting on Kyron's yes",
  changes: "Changes asked",
  no: "Not going out",
  cleared: "Cleared to post",
  posted: "Posted",
  replaced: "Replaced by a newer version",
  removed: "Taken down",
});
// An answer can change until the video is posted.
const ANSWERABLE = ["review", "approved", "changes", "no", "cleared"];
const ANSWERS = Object.freeze({ approve: "approved", changes: "changes", no: "no" });

function reviewInput(body) {
  const b = obj(body);
  const title = text(b.title, 120);
  if (!title) return { error: "title_required" };
  if (b.consent_ok !== true) return { error: "consent_needed" };
  if (b.replaces && !idOk(b.replaces)) return { error: "not_found" };
  const caption = longText(b.caption, 600) || null;
  const words = bannedIn([title, caption || ""].join(" "));
  if (words.length) return { error: "banned_words", words };
  return { value: { title, caption, set_name: text(b.set_name, 80) || null, saved_to: text(b.saved_to, 200) || null, consent_ok: true, replaces: b.replaces || null } };
}
function answerInput(body, owner) {
  const b = obj(body);
  if (!ANSWERS[b.answer]) return { error: "invalid_answer" };
  const note = longText(b.note, 2000) || null;
  if (b.answer === "changes" && !note) return { error: "say_what_to_change" };
  // Kyron can record a yes the room gave another way, and says how it came.
  if (b.answer === "approve" && owner && !note) return { error: "say_how_they_said_yes" };
  // The second the words are about, when there are words.
  const at = Math.floor(Number(b.at_second));
  return { value: { answer: b.answer, note, at_second: note && b.at_second != null && b.at_second !== "" && Number.isFinite(at) && at >= 0 && at <= 36000 ? at : null } };
}
// What the timeline under a video draws (migration 060). Every part is
// optional but the length; anything that isn't a sensible number is refused,
// and what falls outside the video is trimmed to it.
function timelineInput(body) {
  const b = obj(body), bad = { error: "invalid_timeline" };
  const num = (v, lo, hi) => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
  const round = (n) => Math.round(n * 100) / 100;
  const seconds = num(b.seconds, 0.1, 36000);
  if (seconds === null) return bad;
  const out = { seconds: round(seconds) };
  const spans = (list, max, extra) => {
    if (!Array.isArray(list) || list.length > max) return null;
    const rows = [];
    for (const x of list) {
      const a = num(obj(x).a, 0, 36000), z = num(obj(x).b, 0, 36000);
      if (a === null || z === null || z <= a) return null;
      if (a >= seconds) continue;
      const more = extra ? extra(x) : {};
      if (!more) return null;
      rows.push({ a: round(a), b: round(Math.min(z, seconds)), ...more });
    }
    return rows.sort((x, y) => x.a - y.a);
  };
  if (b.clips != null) { const v = spans(b.clips, 200, (x) => ({ name: text(x.name, 40) || "Clip" })); if (!v) return bad; if (v.length) out.clips = v; }
  if (b.light != null) { const v = spans(b.light, 60); if (!v) return bad; if (v.length) out.light = v; }
  if (b.lines != null) { const v = spans(b.lines, 120, (x) => { const t = text(x.text, 240); return t ? { text: t } : null; }); if (!v) return bad; if (v.length) out.lines = v; }
  if (b.wave != null) {
    if (!Array.isArray(b.wave) || b.wave.length > 600 || b.wave.some((n) => num(n, 0, 100) === null)) return bad;
    if (b.wave.length) out.wave = b.wave.map(Math.round);
  }
  for (const [k, lo, hi] of [["lufs", -100, 10], ["peak", -150, 20], ["footage", 0, 100]]) {
    if (b[k] == null) continue;
    const n = num(b[k], lo, hi);
    if (n === null) return bad;
    out[k] = Math.round(n * 10) / 10;
  }
  if (b.silent === true) out.silent = true;
  return { value: out };
}
function noteInput(body, { video = false } = {}) {
  const b = obj(body);
  const words = longText(b.body, 2000);
  if (!words) return { error: "note_required" };
  let at = null;
  if (video && b.at_second !== undefined && b.at_second !== null && b.at_second !== "") {
    at = Math.floor(Number(b.at_second));
    if (!Number.isFinite(at) || at < 0 || at > 36000) return { error: "invalid_time" };
  }
  return { value: { body: words, at_second: at } };
}

// ── Footage drop ────────────────────────────────────────────────────────
const SHOOT_STATUS = Object.freeze({ sent: "Sent", received: "Received", labeled: "Labeled", cutting: "Being cut", delivered: "Delivered", dropped: "Called off" });
const CONSENT = Object.freeze({ not_checked: "Consent not checked yet", some_held: "Some clips held for consent", cleared: "Everyone cleared" });
const RELEASES = Object.freeze({ everyone: "Everyone on camera has a signed release", not_everyone: "Not everyone has one", not_sure: "Not sure" });
const MINORS = Object.freeze({ yes: "Someone on camera is under 18", no: "Everyone is an adult", not_sure: "Not sure" });

function shootInput(body) {
  const b = obj(body);
  const name = text(b.name, 120);
  if (!name) return { error: "shoot_name_required" };
  const url = httpsUrl(b.source_url, FOOTAGE_HOSTS);
  if (!url) return { error: "footage_link" };
  if (!RELEASES[b.releases]) return { error: "say_releases" };
  if (!MINORS[b.minors]) return { error: "say_minors" };
  let shot_on = null;
  if (b.shot_on) {
    if (!W.realDay(b.shot_on)) return { error: "invalid_due" };
    shot_on = b.shot_on;
  }
  return { value: { name, source_url: url, releases: b.releases, minors: b.minors, shot_on, notes: longText(b.notes, 600) || null } };
}
// What Kyron's team found: { status?, consent?, clips?, labeled?, held?, save_to?, team_note? }.
function shootPatch(body, now) {
  const b = obj(body);
  const out = {};
  if (b.status !== undefined) {
    if (!SHOOT_STATUS[b.status]) return { error: "invalid_status" };
    out.status = b.status;
  }
  if (b.consent !== undefined) {
    if (!CONSENT[b.consent]) return { error: "invalid_consent" };
    out.consent = b.consent;
  }
  for (const k of ["clips", "labeled", "held"]) {
    if (b[k] === undefined) continue;
    if (b[k] === null || b[k] === "") { out[k] = null; continue; }
    const n = Number(b[k]);
    if (!Number.isInteger(n) || n < 0 || n > 100000) return { error: "invalid_count" };
    out[k] = n;
  }
  if (b.save_to !== undefined) out.save_to = text(b.save_to, 200) || null;
  if (b.team_note !== undefined) out.team_note = longText(b.team_note, 600) || null;
  if (!Object.keys(out).length) return { error: "nothing_to_change" };
  // Checked against the row as it will be.
  const next = { ...now, ...out };
  if (["cutting", "delivered"].includes(next.status) && next.consent === "not_checked") return { error: "consent_first" };
  if (next.clips != null && ((next.labeled || 0) > next.clips || (next.held || 0) > next.clips)) return { error: "counts_dont_add_up" };
  // Clips can't be all cleared while some are held.
  if (next.consent === "cleared" && (next.held || 0) > 0) return { error: "held_clips" };
  return { value: out };
}

// ── Creative board ──────────────────────────────────────────────────────
const BOARD_KINDS = Object.freeze({ brief: "The brief", shot: "Shots to get", reference: "References", idea: "Ideas" });
function boardInput(body, { partial = false } = {}) {
  const b = obj(body);
  const out = {};
  if (!partial || b.board !== undefined) {
    out.board = text(b.board, 80);
    if (!out.board) return { error: "board_required" };
  }
  if (!partial || b.kind !== undefined) {
    if (!BOARD_KINDS[b.kind]) return { error: "invalid_kind" };
    out.kind = b.kind;
  }
  if (!partial || b.title !== undefined) {
    out.title = text(b.title, 160);
    if (!out.title) return { error: "title_required" };
  }
  if (b.body !== undefined) out.body = longText(b.body, 1500) || null;
  if (b.link_url !== undefined) {
    if (b.link_url === null || b.link_url === "") out.link_url = null;
    else {
      out.link_url = httpsUrl(b.link_url);
      if (!out.link_url) return { error: "invalid_link" };
    }
  }
  if (b.status !== undefined) {
    if (!partial || !["open", "done", "dropped"].includes(b.status)) return { error: "invalid_status" };
    out.status = b.status;
  }
  return { value: out };
}

// ── Learn ───────────────────────────────────────────────────────────────
// Short lessons on the tools, each ending with one step the reader does on
// their own work. turn.kind "do" is done by doing it in the room (the server
// checks); "write" is done by saving an answer. Plain words, no partner's
// name: every room reads the same lessons.
const LESSONS = Object.freeze([
  {
    key: "film-a-session",
    title: "Film a session so it cuts well",
    minutes: 4,
    why: "The edit can only use what the camera caught. Shoot every session the same way and the cut comes back faster and looks like the last one.",
    steps: [
      "Pick one camera spot per drill and stay there. Keep the feet, the hands and the ball in the middle of the frame.",
      "Shoot at 60 frames a second, so the key moment can play again at half speed.",
      "One rep per clip. Start two seconds before the first step, stop two seconds after the finish.",
      "When the coach talks, let it run. Long takes are easier to cut than short ones.",
      "Know who is on camera before you press record. A clip with one person who has no release is a clip nobody can use.",
    ],
    turn: { kind: "write", ask: "Name your three camera spots for the next session, and what each one is for." },
  },
  {
    key: "send-footage",
    title: "Send a shoot in",
    minutes: 2,
    why: "Nothing starts until the footage arrives. One folder and one link gets it moving.",
    steps: [
      "Put every clip from the shoot in one Dropbox or Google Drive folder, named for the session.",
      "Paste the folder's link on the Footage drop tab, and say who has a signed release and whether anyone is under 18. \"Not sure\" is a fine answer.",
      "Then watch it move: received, labeled, consent checked, being cut, delivered. A clip with someone who hasn't said yes is held, and you'll see how many.",
    ],
    turn: { kind: "do", ask: "Send one shoot from the Footage drop tab.", tab: "footage", check: "sent_shoot" },
  },
  {
    key: "give-notes",
    title: "Give notes the edit can use",
    minutes: 3,
    why: "\"I don't love it\" costs a day. \"0:04, start the replay at the plant foot\" costs ten minutes.",
    steps: [
      "Watch it once all the way through without stopping.",
      "Watch it again and stop where something bothers you. The note keeps the second you stopped on.",
      "Say what you see, then what you want. One thing per note.",
      "Approve means yes to this exact version. It still waits for Kyron's yes, and you can take yours back any time before it's posted.",
    ],
    turn: { kind: "do", ask: "Leave one note, at a second, on a video on the Review tab.", tab: "review", check: "timed_note" },
  },
  {
    key: "write-your-standard",
    title: "Write down what good looks like",
    minutes: 6,
    why: "You see things other people miss. Written down, your eye can be used by an editor, a new coach, or an agent, on days you're not in the room.",
    steps: [
      "Pick one thing you always look at. Feet at the break is one. So is the first line of a post.",
      "Write what a plus looks like, in words someone could check on film.",
      "Write what a minus looks like the same way.",
      "Leave out words that only mean \"good\", like sharp or clean, unless you say what makes it so.",
    ],
    turn: { kind: "write", ask: "One thing you always look at. What a plus looks like. What a minus looks like." },
  },
  {
    key: "grade-with-a-reason",
    title: "Grade five reps, with a reason",
    minutes: 8,
    why: "A score says how someone did. A reason teaches the next person how to see it. Reasons are what the system learns your eye from.",
    steps: [
      "Take five reps of the same drill. Say them by team and jersey number, never by name.",
      "Give each one a plus or a minus on the one thing you wrote your standard for.",
      "Add the reason in one line: what you saw, and when in the rep you saw it.",
      "If two reps got the same mark for different reasons, your standard may be two things. Split it.",
    ],
    turn: { kind: "write", ask: "Five reps: the mark and one line of why for each. Jersey numbers only, no names." },
  },
  {
    key: "write-a-true-caption",
    title: "Write a caption that's true",
    minutes: 4,
    why: "People stop for a clear first line, and they come back when what you said was in the video.",
    steps: [
      "Say what they're about to see: the drill, the moment, the place.",
      "Add the one thing to watch for.",
      "Leave out athletes' names, and any promise of exposure, offers, rankings or results.",
      "Say the plain fact in place of a hype word. Some words are off the list here, and this lesson will tell you if you used one.",
    ],
    turn: { kind: "write", ask: "Write the caption for one video on the Review tab.", caption: true },
  },
]);
const LESSON = new Map(LESSONS.map((l) => [l.key, l]));
function lessonInput(key, body) {
  const l = LESSON.get(String(key || ""));
  if (!l) return { error: "not_found" };
  if (l.turn.kind !== "write") return { error: "do_it_in_the_room" };
  const words = longText(obj(body).body, 2000);
  if (!words) return { error: "note_required" };
  if (l.turn.caption) {
    const hits = bannedIn(words);
    if (hits.length) return { error: "banned_words", words: hits };
  }
  return { value: { lesson: l.key, body: words } };
}

// ── What people see ─────────────────────────────────────────────────────
function viewReview(r, url, timeline) {
  return {
    id: r.id, title: r.title, caption: r.caption || null, set_name: r.set_name || null, saved_to: r.saved_to || null,
    version: r.version, replaces: r.replaces || null, status: r.status, status_label: REVIEW_STATUS[r.status] || r.status,
    url: url || null, posted_url: r.posted_url || null, posted_at: r.posted_at || null, room_yes_at: r.room_yes_at || null, cleared_at: r.cleared_at || null,
    created_at: r.created_at, updated_at: r.updated_at || null, timeline: timeline || null,
  };
}
function viewShoot(s) {
  return {
    id: s.id, name: s.name, shot_on: s.shot_on || null, source_url: s.source_url, notes: s.notes || null,
    releases: s.releases, releases_label: RELEASES[s.releases], minors: s.minors, minors_label: MINORS[s.minors],
    status: s.status, status_label: SHOOT_STATUS[s.status], consent: s.consent, consent_label: CONSENT[s.consent],
    clips: s.clips ?? null, labeled: s.labeled ?? null, held: s.held ?? null, save_to: s.save_to || null, team_note: s.team_note || null,
    created_at: s.created_at, updated_at: s.updated_at || null,
  };
}
function viewBoardItem(i) {
  return { id: i.id, board: i.board, kind: i.kind, title: i.title, body: i.body || null, link_url: i.link_url || null, status: i.status, created_at: i.created_at };
}
function viewNote(n) {
  return { id: n.id, kind: n.kind, answer: n.answer || null, body: n.body || null, at_second: n.at_second ?? null, created_at: n.created_at };
}

module.exports = {
  BUCKET, URL_SECONDS, maxMb, idOk, videoKey, httpsUrl,
  REVIEW_STATUS, ANSWERABLE, ANSWERS, SHOOT_STATUS, CONSENT, RELEASES, MINORS, BOARD_KINDS, LESSONS,
  reviewInput, answerInput, timelineInput, noteInput, shootInput, shootPatch, boardInput, lessonInput,
  viewReview, viewShoot, viewBoardItem, viewNote,
};
