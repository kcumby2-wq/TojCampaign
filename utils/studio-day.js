// The Studio's day (routes/studio-home.js, public/admin/studio.js): today's
// agent runs on one clock, from the Agents room's list (cos_agents, migration
// 051). A schedule is kept there in plain words ("Weekdays 12:23 PM and
// 3:23 PM Eastern"), so this reads the words back into times.
//
// A run is one of:
//   next      still to come today
//   ok        ran, and the list says it went fine
//   failed    ran, and the list says it failed
//   running   going now, as far as the list knows
//   waiting   its time has passed; its report isn't in yet (the list is
//             refreshed three times a day, so this is normal in between)
//   missed    the list was refreshed after its time, and it hadn't run

"use strict";

const TZ = "America/New_York";
const MIN = 60e3, EARLY = 10 * MIN, SEEN = 90 * MIN;
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

const parts = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "long" });
function eastern(ms) {
  const p = Object.fromEntries(parts.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { ymd: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute), weekday: DAYS.indexOf(p.weekday.toLowerCase()), asUtc: Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) };
}
// A clock time in Eastern, on a day, as an instant. Checked twice for the
// days the clocks change.
function at(ymd, minutes) {
  const wall = Date.parse(ymd + "T00:00:00Z") + minutes * MIN;
  let t = wall;
  for (let i = 0; i < 2; i++) t = wall - (eastern(t).asUtc - t);
  return t;
}

const clock = (h, m, half) => (Number(h) % 12) * 60 + Number(m) + (/p/i.test(half) ? 720 : 0);
function times(words) {
  const s = String(words || ""), every = /every (\d+) hours?,?\s+(?:from\s+)?(\d{1,2}):(\d{2})\s*([AP]M)\s+to\s+(\d{1,2}):(\d{2})\s*([AP]M)/i.exec(s);
  if (every) {
    const out = [], step = Number(every[1]) * 60, end = clock(every[5], every[6], every[7]);
    for (let t = clock(every[2], every[3], every[4]); step > 0 && t <= end; t += step) out.push(t);
    return out;
  }
  return [...new Set([...s.matchAll(/(\d{1,2}):(\d{2})\s*([AP]M)/gi)].map((m) => clock(m[1], m[2], m[3])))].sort((a, b) => a - b);
}
// The weekdays a schedule runs on, or null when it isn't a weekly pattern
// (monthly, quarterly, once, a stretch of dates).
function weekdays(words) {
  const s = String(words || "").toLowerCase();
  if (/monthly|quarterly|yearly|\bonce\b|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/.test(s)) return null;
  const span = /(sun|mon|tues|wednes|thurs|fri|satur)days?\s+to\s+(sun|mon|tues|wednes|thurs|fri|satur)day/.exec(s);
  if (span) { const a = DAYS.indexOf(span[1] + "day"), b = DAYS.indexOf(span[2] + "day"), out = []; for (let d = a; ; d = (d + 1) % 7) { out.push(d); if (d === b) return out; } }
  if (/\bweekdays\b/.test(s)) return [1, 2, 3, 4, 5];
  const named = DAYS.map((d, i) => (s.includes(d) ? i : -1)).filter((i) => i >= 0);
  if (named.length) return named;
  return /\bdaily\b|^every \d+ hours?/.test(s) ? [0, 1, 2, 3, 4, 5, 6] : null;
}

// The Studio's own tracks. An agent that fits none is shown by its area.
const TRACKS = [
  { id: "footage", name: "Footage", fits: /footage|archive keeper/i },
  { id: "make", name: "Make", fits: /slate run|overnight cut|film builder/i },
  { id: "check", name: "Check", fits: /consent|creative review|creative desk/i },
  { id: "deliver", name: "Bring to you", fits: /studio desk/i },
  { id: "post", name: "Post", fits: /publisher|posting planner/i },
];
const trackOf = (a) => { const t = TRACKS.find((x) => x.fits.test(a.name || "")); return t ? t.id : null; };

function stateOf(t, later, a, now, seen) {
  if (t > now) return "next";
  if (seen.some((s) => s >= t - EARLY && s <= t + SEEN)) return "ok";
  const last = a.last_run_at ? Date.parse(a.last_run_at) : NaN, synced = a.synced_at ? Date.parse(a.synced_at) : NaN;
  if (last >= t - EARLY) return later && last >= later - EARLY ? "waiting" : a.last_status === "failed" ? "failed" : a.last_status === "running" ? (now - last < 3 * 60 * MIN ? "running" : "waiting") : "ok";
  return synced > t + SEEN ? "missed" : "waiting";
}

// seen: { "<agent name pattern>": [instants the Studio itself saw it work] }
function runs(rows, nowDate, seen = []) {
  const now = nowDate.getTime(), today = eastern(now), out = [];
  for (const a of rows || []) {
    if (a.kind !== "scheduled" || a.state !== "on") continue;
    const on = weekdays(a.schedule), list = times(a.schedule);
    let when = on && list.length ? (on.includes(today.weekday) ? list.map((m) => at(today.ymd, m)) : []) : null;
    if (!when) when = [a.last_run_at, a.next_run_at].filter(Boolean).map((x) => Date.parse(x)).filter((t) => Number.isFinite(t) && eastern(t).ymd === today.ymd);
    const mine = seen.filter((s) => s.fits.test(a.name || "")).flatMap((s) => s.at);
    when.forEach((t, i) => out.push({ id: a.id, name: a.name, area: a.area || "Other", track: trackOf(a), at: new Date(t).toISOString(), minutes: eastern(t).minutes, state: stateOf(t, when[i + 1], a, now, mine) }));
  }
  return out.sort((x, y) => x.at.localeCompare(y.at) || x.name.localeCompare(y.name));
}

module.exports = { TZ, TRACKS: TRACKS.map(({ id, name }) => ({ id, name })), eastern, at, times, weekdays, trackOf, runs };
