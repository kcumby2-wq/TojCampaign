"use strict";
// Notifications about fires in Kyron's Action Queue (migration 047). Every
// few minutes, inside the web server: a fire in cos_queue that no agent's
// message has named yet (alerted_at) and the app hasn't sent (notified_at)
// goes to the owners' phones, once.
//
// Quiet hours, 11 PM to 6 AM Eastern: nothing goes but a Consent item (a
// takedown, or a safety note about a minor), as the Chief of Staff SOP v1.2
// says. Anything else waits for 6 AM.
//
// The notification carries the item's number and area only, never its title.
//
// The same pass watches the Chief of Staff runs (migration 049): a run that
// reported a problem (cos_runs.ok false), or a run that was due more than two
// hours ago and neither reported nor copied the queue since, goes to Kyron's
// phone once, in counts and fixed words. Quiet hours hold these too.
//
//   COS_QUEUE_WORKER=off   don't run it here

const Q = require("./cos-queue");
const push = require("./push");
const { staffEmails } = require("./staff");
// Who hears about runs: whoever may answer the queue (Q.canDecide): the
// people on COS_DECIDERS, or else the owner account (users.role 'admin') on
// the staff list. If neither can be found, every owner.
async function runRecipients(sb) {
  const staff = staffEmails();
  const named = [...Q.deciders()].filter((e) => staff.has(e));
  if (named.length) return named;
  const { data, error } = await sb.from("users").select("email,role").eq("role", "admin");
  const owners = error ? [] : (data || []).map((u) => String(u.email || "").trim().toLowerCase()).filter((e) => staff.has(e));
  return owners.length ? owners : [...staff];
}
const { getSupabase } = require("./supabase");

const EVERY_MS = 5 * 60 * 1000;
const FIRST_MS = 45 * 1000;
const PER_PASS = 10;
const notSetUp = (e) => !!e && (e.code === "42P01" || e.code === "PGRST205" || /does not exist|Could not find the table|schema cache/i.test(String(e.message || "")));

// One pass. Returns how many notifications went (tests call it with a clock).
async function pass(now = new Date()) {
  const sb = getSupabase();
  if (!sb) return 0;
  const to = [...staffEmails()];
  if (!to.length) return 0;
  const { data, error } = await sb
    .from("cos_queue")
    .select("ask,area,kind,sort,status,alerted_at,notified_at")
    .eq("sort", "fire")
    .eq("status", "waiting")
    .is("alerted_at", null)
    .is("notified_at", null)
    .limit(PER_PASS);
  if (error) {
    if (!notSetUp(error)) console.warn("[cos-queue] fire check failed:", error.message);
    return 0;
  }
  const isQuiet = Q.quiet(now);
  let sent = 0;
  for (const item of data || []) {
    if (isQuiet && !Q.overnightOk(item)) continue;
    // Claimed in one update, so a second server can't send it too.
    const { data: claimed, error: e2 } = await sb
      .from("cos_queue")
      .update({ notified_at: now.toISOString() })
      .eq("ask", item.ask)
      .is("notified_at", null)
      .select("ask");
    if (e2 || !claimed || !claimed.length) continue;
    try {
      await push.notify(to, Q.pushPayload(item));
      sent++;
    } catch (e) {
      console.warn("[cos-queue] notify failed:", e && e.message);
    }
  }
  return sent;
}

// The runs: a reported problem, or a run due over two hours ago that neither
// reported nor copied the queue since. Each one is told once. Returns how
// many notifications went.
async function runsPass(now = new Date()) {
  const sb = getSupabase();
  if (!sb) return 0;
  if (Q.quiet(now)) return 0;
  const to = await runRecipients(sb);
  if (!to.length) return 0;
  let sent = 0;

  const { data: failed, error } = await sb
    .from("cos_runs")
    .select("id,run,ok,missed,alerted_at,started_at")
    .eq("ok", false)
    .eq("missed", false)
    .is("alerted_at", null)
    .gte("started_at", new Date(now.getTime() - 48 * 3600 * 1000).toISOString())
    .limit(PER_PASS);
  if (error) {
    // Before migration 049 there's nothing to watch.
    if (!notSetUp(error)) console.warn("[cos-queue] runs check failed:", error.message);
    return 0;
  }
  for (const r of failed || []) {
    const { data: claimed, error: e2 } = await sb.from("cos_runs").update({ alerted_at: now.toISOString() }).eq("id", r.id).is("alerted_at", null).select("id");
    if (e2 || !claimed || !claimed.length) continue;
    try {
      await push.notify(to, Q.runPushPayload("failed", r.run, r.id));
      sent++;
    } catch (e) {
      console.warn("[cos-queue] notify failed:", e && e.message);
    }
  }

  // The last run due at least two hours ago.
  const due = Q.lastDueRun(now);
  if (!due || now.getTime() - due.at.getTime() > 24 * 3600 * 1000) return sent;
  const from = new Date(due.at.getTime() - 15 * 60 * 1000).toISOString();
  const [reports, last] = await Promise.all([
    sb.from("cos_runs").select("id,run,started_at,missed").eq("run", due.run).gte("started_at", from).limit(5),
    sb.from("cos_queue").select("synced_at").order("synced_at", { ascending: false }).limit(1),
  ]);
  if (reports.error || last.error) return sent;
  // Nothing copied yet at all: the copy isn't running here.
  if (!last.data || !last.data.length) return sent;
  if ((reports.data || []).length) return sent;
  if (new Date(last.data[0].synced_at).getTime() >= Date.parse(from)) return sent;
  // Noted once: the unique index on (run, started_at) for missed rows.
  const { data: noted, error: e3 } = await sb
    .from("cos_runs")
    .insert({ run: due.run, started_at: due.at.toISOString(), finished_at: due.at.toISOString(), ok: false, missed: true, note: "Didn't report or copy the queue by two hours after its time", alerted_at: now.toISOString() })
    .select("id")
    .single();
  if (e3 || !noted) return sent;
  try {
    await push.notify(to, Q.runPushPayload("missed", due.run, noted.id));
    sent++;
  } catch (e) {
    console.warn("[cos-queue] notify failed:", e && e.message);
  }
  return sent;
}

let timer = null;
function start() {
  if (String(process.env.COS_QUEUE_WORKER || "").toLowerCase() === "off") return;
  if (timer) return;
  const run = () => {
    pass().catch((e) => console.warn("[cos-queue] pass failed:", e && e.message));
    runsPass().catch((e) => console.warn("[cos-queue] runs pass failed:", e && e.message));
  };
  setTimeout(run, FIRST_MS).unref();
  timer = setInterval(run, EVERY_MS);
  timer.unref();
}

module.exports = { pass, runsPass, start };
