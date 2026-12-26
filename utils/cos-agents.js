// The Agents room: how each agent is doing (migration 051, routes/cos-agents.js,
// public/app/agents.js, docs/cos-agents.md).
//
// A scheduled agent is one of:
//   failed      its last run failed
//   late        on, but when the list was last checked its next run was more than
//               2 hours overdue. The list is checked three times a day, so a run
//               that came due since then isn't late: nobody has looked yet.
//   not_yet     on, and it hasn't run yet
//   ok          on, last run fine (or running now)
//   paused      switched off
//   gone        the task was deleted; the row stays for the record
// A console agent (the admin site's on-demand agents) is "console".

"use strict";

const LATE_MS = 2 * 3600 * 1000;
const STALE_MS = 36 * 3600 * 1000;

const STATES = {
  failed: { label: "Last run failed", tone: "bad", order: 0 },
  late: { label: "Missed its run", tone: "warn", order: 1 },
  not_yet: { label: "Hasn't run yet", tone: "info", order: 2 },
  ok: { label: "Running fine", tone: "ok", order: 3 },
  paused: { label: "Paused", tone: "muted", order: 4 },
  console: { label: "When you run it", tone: "info", order: 5 },
  gone: { label: "Deleted", tone: "muted", order: 6 },
};

const ms = (v) => (v ? new Date(v).getTime() : NaN);

function health(a, now) {
  const t = now.getTime();
  if (a.kind === "console") return "console";
  if (a.state === "gone") return "gone";
  if (a.state === "paused") return "paused";
  if (a.last_status === "failed") return "failed";
  const looked = Number.isFinite(ms(a.synced_at)) ? Math.min(t, ms(a.synced_at)) : t;
  if (Number.isFinite(ms(a.next_run_at)) && ms(a.next_run_at) < looked - LATE_MS) return "late";
  if (!a.last_run_at) return "not_yet";
  return "ok";
}

const FIELDS = ["id", "kind", "name", "area", "schedule", "job", "alone", "asks", "never", "notifies", "last_run_at", "last_status", "next_run_at", "open_href"];

function viewAgent(a, now) {
  const h = health(a, now);
  const out = {};
  for (const k of FIELDS) out[k] = a[k] === undefined ? null : a[k];
  out.health = h;
  out.label = STATES[h].label;
  out.tone = STATES[h].tone;
  return out;
}

function view(rows, now) {
  const agents = (rows || []).map((a) => viewAgent(a, now));
  agents.sort((x, y) => {
    const o = STATES[x.health].order - STATES[y.health].order;
    if (o) return o;
    const nx = ms(x.next_run_at), ny = ms(y.next_run_at);
    if (Number.isFinite(nx) && Number.isFinite(ny) && nx !== ny) return nx - ny;
    return String(x.name).localeCompare(String(y.name));
  });
  const counts = {};
  for (const k of Object.keys(STATES)) counts[k] = 0;
  for (const a of agents) counts[a.health]++;
  const synced = (rows || []).filter((a) => a.kind === "scheduled" && a.synced_at).map((a) => ms(a.synced_at));
  const syncedAt = synced.length ? new Date(Math.max(...synced)).toISOString() : null;
  return {
    agents,
    counts,
    needs_you: counts.failed + counts.late,
    synced_at: syncedAt,
    stale: !syncedAt || now.getTime() - ms(syncedAt) > STALE_MS,
  };
}

module.exports = { STATES, LATE_MS, STALE_MS, health, view, viewAgent };
