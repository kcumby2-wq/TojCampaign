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
//   COS_QUEUE_WORKER=off   don't run it here

const Q = require("./cos-queue");
const push = require("./push");
const { staffEmails } = require("./staff");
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

let timer = null;
function start() {
  if (String(process.env.COS_QUEUE_WORKER || "").toLowerCase() === "off") return;
  if (timer) return;
  const run = () => pass().catch((e) => console.warn("[cos-queue] pass failed:", e && e.message));
  setTimeout(run, FIRST_MS).unref();
  timer = setInterval(run, EVERY_MS);
  timer.unref();
}

module.exports = { pass, start };
