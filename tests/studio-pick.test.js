// The day's picks and the line (utils/studio-pick.js, utils/studio-line.js):
// which few pieces come to Kyron, why, and where work is piling up. Made-up
// pieces only.
//
//   node --test tests/studio-pick.test.js

const { test } = require("node:test");
const assert = require("node:assert/strict");
const P = require("../utils/studio-pick");
const { line, onDrive } = require("../utils/studio-line");

const NOW = new Date("2030-01-10T17:00:00Z"); // noon in New York
const SLIDES = [{ t: "image" }, { t: "image" }], CUT = [{ t: "video" }];
const NAMES = "apple river stone cloud maple ember frost cedar pearl amber coral slate flint grove haven delta comet bloom crest ridge".split(" ");
let n = 0;
const piece = (x = {}) => { n++; return { id: "2030-01-10-" + String(n).padStart(2, "0"), day: "2030-01-10", lane: "TOJ", title: NAMES[n % 20] + " " + NAMES[(n * 7 + 3) % 20] + " " + n, hook: "", status: "review", check_state: "pass", media: SLIDES, created_at: "2030-01-10T11:00:00Z", ...x }; };
const ids = (t) => t.picks.map((x) => x.id);
const auto = (p) => p.lane === "TOJ";

test("the best read comes first, and each pick says why", () => {
  const rows = [piece({ lane: "Pylon", taste: 50, taste_why: "Fine" }), piece({ lane: "Agency", taste: 90, taste_why: "The strongest line of the week" }), piece({ lane: "Subject Medias", taste: 70 })];
  const t = P.today(rows, { now: NOW });
  assert.deepEqual(ids(t), [rows[1].id, rows[2].id, rows[0].id]);
  assert.equal(t.picks[0].why[0], "The strongest line of the week");
  assert.deepEqual([t.size, t.left, t.pool], [3, 3, 0]);
});

test("real footage beats slides with the same read", () => {
  const rows = [piece({ taste: 60 }), piece({ taste: 60, media: CUT, lane: "Pylon" })];
  assert.equal(ids(P.today(rows, { now: NOW, auto }))[0], rows[1].id);
});

test("no lane takes the day, and most of it isn't left for his hands", () => {
  const rows = [...Array(8)].map(() => piece({ lane: "Pylon", taste: 95 })).concat([...Array(4)].map(() => piece({ lane: "TOJ", taste: 50 })), piece({ lane: "Agency", taste: 50 }), piece({ lane: "Subject Medias", taste: 50 }), piece({ lane: "Sky's the Limit", taste: 50 }));
  const got = ids(P.today(rows, { now: NOW, auto })).map((id) => rows.find((r) => r.id === id).lane);
  assert.equal(got.length, 6);
  assert.equal(got.filter((l) => l === "Pylon").length, 2);
  assert.equal(got.filter((l) => l === "TOJ").length, 2, "two that post by themselves");
});

test("when little is waiting, one lane may fill the day", () => {
  assert.equal(P.today([...Array(5)].map(() => piece()), { now: NOW }).size, 5);
});

test("what needs a fix, has no files, read low or waited too long is set aside, with the reason", () => {
  const rows = [piece(), piece({ check_state: "fix" }), piece({ media: [] }), piece({ taste: 20, taste_why: "Said better elsewhere" }), piece({ day: "2029-12-01" })];
  const t = P.today(rows, { now: NOW });
  assert.deepEqual(ids(t), [rows[0].id]);
  assert.deepEqual(rows.slice(1).map((r) => t.aside[r.id]), ["Its check asks for a fix", "Its files haven't come in", "Said better elsewhere", "Waited more than 21 days"]);
});

test("two pieces that say the same thing never come together, or after a yes to one", () => {
  const a = piece({ title: "Four questions every mini-doc answers", taste: 80 }), b = piece({ title: "Four questions a mini-doc answers", taste: 70 });
  let t = P.today([a, b], { now: NOW });
  assert.deepEqual(ids(t), [a.id]);
  assert.match(t.aside[b.id], /^Says the same as “Four questions every/);
  t = P.today([{ ...a, status: "posted", answered_at: "2030-01-08T15:00:00Z" }, b], { now: NOW });
  assert.deepEqual([ids(t), t.aside[b.id]], [[], "Says the same as one you said yes to"]);
});

test("the set holds still while he works through it, and new pieces wait for tomorrow", () => {
  const rows = [...Array(12)].map((_, i) => piece({ lane: ["TOJ", "Pylon", "Agency", "Subject Medias"][i % 4], taste: 90 - i }));
  const first = P.today(rows, { now: NOW, auto });
  for (const [i, status] of [[0, "approved"], [1, "rejected"], [2, "changes"]]) Object.assign(rows.find((r) => r.id === first.picks[i].id), { status, answered_at: "2030-01-10T16:30:00Z" });
  rows.push(piece({ taste: 100, media: CUT, created_at: "2030-01-10T16:45:00Z" }));
  const then = P.today(rows, { now: NOW, auto });
  assert.deepEqual(ids(then), ids(first));
  assert.equal(then.left, 3);
  assert.equal(ids(P.today(rows, { now: new Date("2030-01-11T15:00:00Z"), auto }))[0], rows[12].id, "it leads the next morning");
});

test("a yes the publisher has already scheduled still counts as today's", () => {
  const rows = [piece({ status: "scheduled", answered_at: "2030-01-10T15:00:00Z" }), piece()];
  const t = P.today(rows, { now: NOW });
  assert.deepEqual([t.size, t.left], [2, 1]);
});

test("his answers move what comes next", () => {
  const said = (media, status, i) => piece({ media, status, lane: "Agency", answered_at: "2030-01-0" + (i + 1) + "T15:00:00Z", day: "2030-01-01" });
  const past = [...Array(6)].flatMap((_, i) => [said(CUT, "posted", i), said(SLIDES, "rejected", i)]);
  const slides = piece({ taste: 70 }), one = piece({ taste: 62, media: [{ t: "image" }] });
  assert.equal(ids(P.today([slides, one], { now: NOW }))[0], slides.id);
  assert.equal(ids(P.today([...past, slides, one], { now: NOW }))[0], one.id, "six noes to carousels outweigh a slightly better read");
  assert.deepEqual(P.learned(past), [{ what: "cuts of your footage", yes: 6, of: 6 }, { what: "Agency", yes: 6, of: 12 }, { what: "carousels", yes: 0, of: 6 }]);
  assert.deepEqual(P.learned(past.slice(0, 2)), [], "two answers say nothing yet");
  assert.deepEqual(P.today([...past, piece({ media: CUT })], { now: NOW }).picks[0].why.slice(0, 2), ["Your real footage", "You said yes to 6 of 6 cuts of your footage"]);
});

test("his dials are kept in range", () => {
  assert.deepEqual(P.dials(null), { picks: 6, keep_days: 21, slides_full: 5 });
  assert.deepEqual(P.dials({ picks: 3, keep_days: 400, slides_full: 0 }), { picks: 3, keep_days: 21, slides_full: 0 });
  assert.equal(P.today([...Array(9)].map(() => piece()), { now: NOW, quota: { picks: 3 } }).size, 3);
});

// ── The line ────────────────────────────────────────────────────────────
const LANES = ["TOJ", "Pylon"];
const clip = (id, consent, folder = "Session 1") => ({ id, name: id + ".MP4", consent, folder });
const lineOf = (x) => line({ now: NOW, lanes: LANES, auto, today: P.today(x.pieces || [], { now: NOW, auto }), ...x });
const step = (l, id) => l.steps.find((s) => s.id === id);

test("ten steps, who does each, and an honest count of the ones that need nobody", () => {
  const l = lineOf({ pieces: [piece(), piece({ media: CUT }), piece({ check_state: "fix" })], clips: [clip("a", "cleared"), clip("b", "unknown"), clip("c", "unknown", "Session 2")] });
  assert.equal(l.steps.length, 10);
  assert.deepEqual([l.alone, l.of], [7, 10]);
  assert.deepEqual(l.steps.filter((s) => s.who === "you").map((s) => s.id), ["consent", "yes"]);
  assert.equal(step(l, "post").who, "both", "one lane of two posts by itself");
  assert.deepEqual([step(l, "consent").n, step(l, "consent").say], [2, "not marked, in 2 folders"]);
  assert.equal(step(l, "make").say, "1 cut, 2 slide sets");
  assert.deepEqual([step(l, "check").n, step(l, "check").say], [2, "passed, 1 needs a fix"]);
  const all = line({ now: NOW, lanes: LANES, auto: () => true });
  assert.deepEqual([step(all, "post").who, all.alone], ["agents", 8]);
});

test("it names the one place work piles up: his yes, then posts by hand, then consent", () => {
  assert.match(lineOf({ pieces: [piece(), piece()] }).stuck.say, /^2 pieces wait on your answer\. Nothing has been answered this week/);
  assert.equal(lineOf({ pieces: [piece({ status: "approved", answered_at: "2030-01-10T15:00:00Z" }), ...[...Array(5)].map(() => piece({ check_state: "fix" }))] }).stuck, null, "once today's picks are answered it stops pointing at him");
  const yes = [...Array(3)].map(() => piece({ lane: "Pylon", status: "approved", answered_at: "2030-01-10T15:00:00Z" }));
  assert.deepEqual(lineOf({ pieces: yes }).stuck, { id: "post", say: "3 pieces you said yes to wait for you to post by hand." });
  assert.equal(lineOf({ clips: [clip("a", "unknown")] }).stuck.id, "consent");
  assert.equal(lineOf({}).stuck, null);
});

test("cleared footage that never left Google Drive is counted once, and not when a copy came over", () => {
  const far = "1" + "a".repeat(30);
  assert.ok(onDrive(far) && onDrive("drive-9") && !onDrive("id:abc"));
  const clips = [{ id: far, name: "A.MP4", consent: "cleared" }, { id: "1" + "b".repeat(30), name: "B.MP4", consent: "cleared" }, { id: "id:b", name: "B.MP4", consent: "cleared" }];
  assert.equal(step(lineOf({ clips }), "in").say, "1 cleared clip is only in Google Drive");
  assert.equal(step(lineOf({ clips }), "find").n, 1);
});
