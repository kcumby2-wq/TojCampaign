// The line (public/admin/studio.js, docs/studio-picks.md): the ten steps from
// footage to a post, who does each one, how it went in the last seven days,
// and the one place work is piling up. Counts only; no database here.
//
// who: agents   runs without Kyron
//      you      his: consent and the yes
//      both     agents where a lane has an account, his hands where it doesn't

"use strict";

const P = require("./studio-pick");
const DAY = 864e5;
const many = (n, one, more) => `${n.toLocaleString("en-US")} ${n === 1 ? one : more}`;
const ok = (c) => c.consent === "cleared" || c.consent === "no_athletes";
// A clip keeps its file's own id: Google Drive's are long and start with 1.
const onDrive = (id) => /^(drive-|1[\w-]{24,}$)/.test(String(id || ""));

function line({ now = new Date(), pieces = [], clips = [], today = null, lanes = [], auto = () => false } = {}) {
  const since = now.getTime() - 7 * DAY, late = (v) => v && Date.parse(v) >= since;
  const made = pieces.filter((p) => Date.parse(p.day) >= since - DAY && p.status !== "superseded" && p.status !== "blocked"), cuts = made.filter(P.filmed).length;
  const said = pieces.filter((p) => late(p.answered_at)), posted = pieces.filter((p) => p.status === "posted" && late(p.posted_at)), hand = pieces.filter((p) => p.status === "approved" && !auto(p)).length;
  const unmarked = clips.filter((c) => c.consent === "unknown"), folders = new Set(unmarked.map((c) => c.folder || "")).size;
  const copied = new Set(clips.filter((c) => ok(c) && !onDrive(c.id)).map((c) => c.name)), far = clips.filter((c) => ok(c) && onDrive(c.id) && !copied.has(c.name)).length, ready = clips.filter((c) => ok(c) && !onDrive(c.id)).length;
  const waiting = pieces.filter((p) => p.status === "review").length, open = lanes.filter((l) => auto({ lane: l, media: [{ t: "video" }] })).length, fixes = made.filter((p) => p.check_state !== "pass").length;
  const steps = [
    { id: "in", name: "Footage in", who: "agents", n: clips.length, say: far ? `${many(far, "cleared clip is", "cleared clips are")} only in Google Drive` : "Every clip listed" },
    { id: "consent", name: "Consent", who: "you", n: unmarked.length, say: unmarked.length ? `not marked, in ${many(folders, "folder", "folders")}` : "All marked" },
    { id: "find", name: "Find moments", who: "agents", n: ready, say: ready === 1 ? "clip ready to cut" : "clips ready to cut" },
    { id: "write", name: "Write", who: "agents", n: made.length, say: "written this week" },
    { id: "make", name: "Make", who: "agents", n: made.length, say: `${many(cuts, "cut", "cuts")}, ${many(made.length - cuts, "slide set", "slide sets")}` },
    { id: "check", name: "Check", who: "agents", n: made.length - fixes, say: fixes ? `passed, ${fixes} ${fixes === 1 ? "needs" : "need"} a fix` : "passed" },
    { id: "pick", name: "Pick", who: "agents", n: today ? today.size : 0, say: `today, from ${waiting} waiting` },
    { id: "yes", name: "Your yes", who: "you", n: said.length, say: "answered this week" },
    { id: "post", name: "Post", who: open && open === lanes.length ? "agents" : "both", n: posted.length, say: `posted this week. ${open} of ${lanes.length} lanes post by themselves` },
    { id: "learn", name: "Learn", who: "agents", n: today ? today.answered : 0, say: "answers behind the picks" },
  ];
  // Where work piles up: his yes, while today's picks still wait on it; then
  // posts waiting on his hands; then footage nobody has cleared.
  const stuck = waiting && (!today || today.left) && said.length * 2 < made.length ? { id: "yes", say: `${many(waiting, "piece waits", "pieces wait")} on your answer. ${said.length ? `You answered ${said.length} this week; the agents made ${made.length}.` : "Nothing has been answered this week, so nothing can post."}` }
    : hand > 2 ? { id: "post", say: `${many(hand, "piece you said yes to waits", "pieces you said yes to wait")} for you to post by hand.` }
    : ready < 20 && unmarked.length ? { id: "consent", say: `Only ${many(ready, "cleared clip", "cleared clips")} to cut from. ${many(unmarked.length, "clip waits", "clips wait")} for your mark.` } : null;
  return { steps, alone: steps.filter((s) => s.who === "agents").length, of: steps.length, stuck };
}

module.exports = { line, onDrive };
