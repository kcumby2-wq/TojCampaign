// The day's picks (docs/studio-picks.md): out of every piece waiting, the few
// that come to Kyron today, best first, each with the reason it was picked.
// The rest wait in the pool. Nothing here answers for him: it only sets the
// order. No database here, and the same pieces always give the same picks, so
// the set holds still all day while he works through it.
//
// What counts, in points:
//   the creative read (taste, 0 to 100)      up to 60; 30 while there's none
//   his own answers to pieces like it        up to about 25 either way
//   real footage                             22
//   how fresh it is                          up to 6
//   a yes posts it without his hands         8
// Then variety: no more than a third from one lane, no more than two thirds
// that he'd have to post by hand, and never two pieces saying the same thing.

"use strict";

const { eastern, at } = require("./studio-day");
const DAY = 864e5;
const DEFAULTS = Object.freeze({ picks: 6, keep_days: 21, slides_full: 5 });
const LIMITS = Object.freeze({ picks: [1, 12], keep_days: [7, 60], slides_full: [0, 30] });
const LOW = 40; // a read under this stays in the pool until he looks
const COLS = "id,day,n,lane,format,title,hook,status,check_state,media,answered_at,yes_at,posted_at,created_at,taste,taste_why";
const SAID_YES = ["approved", "scheduled", "pull_requested", "pulled", "failed", "posted"];

// His dials, with anything missing or odd set to the usual.
function dials(quota) {
  const q = quota && typeof quota === "object" ? quota : {}, out = {};
  for (const [k, d] of Object.entries(DEFAULTS)) { const n = Number(q[k]); out[k] = q[k] != null && Number.isInteger(n) && n >= LIMITS[k][0] && n <= LIMITS[k][1] ? n : d; }
  return out;
}

const filmed = (p) => (p.media || []).some((m) => m.t === "video");
const kindOf = (p) => (filmed(p) ? "cuts of your footage" : (p.media || []).length > 1 ? "carousels" : "single pictures");
const time = (v) => (v ? Date.parse(v) : NaN);
const SMALL = new Set("a an and are as at be before by do for from get how in is it its of on one or so that the then this to up what when where who why with you your".split(" "));
const words = (p) => new Set(`${p.title || ""} ${p.hook || ""}`.toLowerCase().replace(/[’']/g, "").split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !SMALL.has(w)));
function alike(a, b) {
  if (!a.size || !b.size) return false;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / (a.size + b.size - both) >= 0.5;
}

// ── What his answers say ────────────────────────────────────────────────
// Yes counts 1, a change half, no nothing. A few answers move the score a
// little, many move it a lot.
const worth = (p) => (SAID_YES.includes(p.status) ? 1 : p.status === "changes" ? 0.5 : 0);
function answers(rows, before) {
  const said = (rows || []).filter((p) => p.answered_at && (before == null || time(p.answered_at) < before) && (SAID_YES.includes(p.status) || p.status === "changes" || p.status === "rejected"));
  const by = new Map();
  let sum = 0;
  for (const p of said) {
    const v = worth(p); sum += v;
    for (const k of ["lane:" + p.lane, "kind:" + kindOf(p)]) { const x = by.get(k) || { n: 0, sum: 0, yes: 0 }; x.n++; x.sum += v; x.yes += v === 1 ? 1 : 0; by.set(k, x); }
  }
  const base = (sum + 1) / (said.length + 2);
  const lean = (k) => { const x = by.get(k); return x ? (x.sum + 3 * base) / (x.n + 3) - base : 0; };
  return { n: said.length, base, by, lean };
}
// In words, the ones with enough answers to mean something.
function learned(rows) {
  const a = answers(rows);
  return [...a.by].filter(([, x]) => x.n >= 3).map(([k, x]) => ({ what: k.slice(5), yes: x.yes, of: x.n })).sort((x, y) => y.yes / y.of - x.yes / x.of || y.of - x.of);
}

// ── The picks ───────────────────────────────────────────────────────────
// auto(p): does a yes on it post by itself?
function today(rows, { now = new Date(), quota = null, auto = () => false } = {}) {
  const d = dials(quota), t = now.getTime(), ymd = eastern(t).ymd, start = at(ymd, 0), cut = at(ymd, 450), said = answers(rows, start);
  // Everything that was waiting when the day began. What he answers today
  // stays in the count, so the set doesn't shift under him.
  const stood = (rows || []).filter((p) => p.status === "review" || (p.answered_at && time(p.answered_at) >= start && (p.status !== "superseded")));
  const past = (rows || []).filter((p) => SAID_YES.includes(p.status) && !(time(p.answered_at) >= start)).map(words);
  const aside = {}, pool = [];
  for (const p of stood) {
    const age = Math.max(0, Math.floor((Date.parse(ymd) - Date.parse(p.day)) / DAY));
    if (p.check_state !== "pass") { aside[p.id] = "Its check asks for a fix"; continue; }
    if (!(p.media || []).length) { aside[p.id] = "Its files haven't come in"; continue; }
    if (p.taste != null && p.taste < LOW) { aside[p.id] = p.taste_why || "The creative read put it low"; continue; }
    if (age > d.keep_days) { aside[p.id] = `Waited more than ${d.keep_days} days`; continue; }
    const by = !!auto(p), k = kindOf(p), like = said.lean("lane:" + p.lane) + said.lean("kind:" + k);
    const x = said.by.get("kind:" + k);
    const why = [p.taste_why || null, filmed(p) && !p.taste_why ? "Your real footage" : null, x && x.n >= 3 && x.yes / x.n > said.base + 0.1 ? `You said yes to ${x.yes} of ${x.n} ${k}` : null, by ? "A yes posts it by itself" : null, !age ? "Made this morning" : null].filter(Boolean);
    pool.push({ p, by, late: time(p.created_at) > cut, words: words(p), why, score: (p.taste == null ? 30 : p.taste * 0.6) + 25 * like + (filmed(p) ? 22 : 0) + Math.max(0, 6 - age * 0.4) + (by ? 8 : 0) });
  }
  // What came in after breakfast waits for tomorrow, unless today is short.
  pool.sort((a, b) => a.late - b.late || b.score - a.score || String(a.p.id).localeCompare(String(b.p.id)));
  const third = Math.max(1, Math.ceil(d.picks / 3)), hands = Math.max(1, Math.ceil((d.picks * 2) / 3)), out = [];
  const same = (c, list) => list.some((w) => alike(c.words, w));
  for (const strict of [true, false]) {
    for (const c of pool) {
      if (out.length >= d.picks) break;
      if (out.includes(c) || same(c, past) || same(c, out.map((x) => x.words))) continue;
      if (strict && (out.filter((x) => x.p.lane === c.p.lane).length >= third || (!c.by && out.filter((x) => !x.by).length >= hands))) continue;
      out.push(c);
    }
  }
  out.sort((a, b) => b.score - a.score);
  for (const c of pool) if (!out.includes(c) && !aside[c.p.id]) { const twin = out.find((x) => alike(c.words, x.words)); if (twin) aside[c.p.id] = `Says the same as “${twin.p.title}”`; else if (same(c, past)) aside[c.p.id] = "Says the same as one you said yes to"; }
  const left = out.filter((c) => c.p.status === "review").length, waiting = (rows || []).filter((p) => p.status === "review");
  return {
    day: ymd, size: out.length, left, picks: out.map((c) => ({ id: c.p.id, why: c.why.slice(0, 2) })),
    pool: waiting.length - left, aside: Object.fromEntries(Object.entries(aside).filter(([id]) => waiting.some((p) => p.id === id))),
    answered: said.n, dials: d,
  };
}

module.exports = { DEFAULTS, LIMITS, LOW, COLS, dials, filmed, kindOf, alike: (a, b) => alike(words(a), words(b)), learned, today };
