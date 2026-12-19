"use strict";
// Email from the campaign rooms (migration 055, docs/workspaces.md).
//
// Three notes, all short, in plain words, carrying counts and a link and never
// a task's or a request's words:
//   * the Monday note: what's waiting for this person in their room, sent
//     only when something is (Monday 8 to 11 AM Eastern, once a week at most);
//   * "Kyron answered your request": to whoever raised it, one an hour at most;
//   * a sign-in link someone asked for: works once, for 15 minutes.
//
// Nothing goes unless all of these are true:
//   * WORKSPACE_EMAILS=on on Render (Kyron's switch for the whole feature);
//   * the app can send email (utils/mailer.js: SMTP or Gmail settings);
//   * the room's own email switch is on (workspaces.emails_on), and the person
//     hasn't turned their emails off (workspace_members.emails). Sign-in
//     links need only the first two: the person asked for one.
//
// ROOMS_URL is where links point (https://toj-rooms.vercel.app unless set).
//
//   WORKSPACE_MAIL_WORKER=off   don't run the Monday pass in this server

const mailer = require("./mailer");
const Q = require("./cos-queue");
const { getSupabase } = require("./supabase");

const env = (k) => String(process.env[k] || "").trim();
const featureOn = () => env("WORKSPACE_EMAILS").toLowerCase() === "on";
const canSend = () => featureOn() && mailer.configured();
const roomsUrl = () => (env("ROOMS_URL") || "https://toj-rooms.vercel.app").replace(/\/+$/, "");
const roomLink = (slug) => roomsUrl() + "/room#" + encodeURIComponent(slug);
const notSetUp = (e) => !!e && (e.code === "42P01" || e.code === "42703" || e.code === "PGRST205" || /does not exist|Could not find|schema cache/i.test(String(e.message || "")));
const plural = (n, one, many) => n + " " + (n === 1 ? one : many);

let send = (m) => mailer.sendMail(m); // tests swap this
function _setSender(fn) {
  send = fn || ((m) => mailer.sendMail(m));
}

// What's waiting for the partner's side of one room.
async function waitingFor(sb, slug, today) {
  const [t, rq, sh] = await Promise.all([
    sb.from("workspace_tasks").select("side,due,status").eq("workspace", slug).eq("status", "open").eq("side", "partner"),
    sb.from("workspace_requests").select("status").eq("workspace", slug).eq("status", "answered"),
    sb.from("cos_shares").select("ask").eq("workspace", slug),
  ]);
  for (const r of [t, rq, sh]) if (r.error) throw r.error;
  const tasks = (t.data || []).length;
  const overdue = (t.data || []).filter((x) => x.due && x.due < today).length;
  const answered = (rq.data || []).length;
  let decisions = 0;
  const asks = (sh.data || []).map((s) => s.ask);
  if (asks.length) {
    const [items, taps] = await Promise.all([
      sb.from("cos_queue").select("ask,status").in("ask", asks),
      sb.from("cos_decisions").select("ask").in("ask", asks).is("taken_at", null).is("withdrawn_at", null),
    ]);
    if (items.error) throw items.error;
    const tapped = new Set(((taps && taps.data) || []).map((x) => x.ask));
    decisions = (items.data || []).filter((i) => i.status === "waiting" && !tapped.has(i.ask)).length;
  }
  return { tasks, overdue, answered, decisions };
}

function digestText(roomName, slug, w) {
  const lines = [];
  if (w.tasks) lines.push("- " + plural(w.tasks, "task", "tasks") + " on your side" + (w.overdue ? " (" + w.overdue + " overdue)" : ""));
  if (w.answered) lines.push("- " + plural(w.answered, "request Kyron answered", "requests Kyron answered"));
  if (w.decisions) lines.push("- " + plural(w.decisions, "decision waiting on your answer", "decisions waiting on your answer"));
  return [
    "Here's what's waiting for you in the " + roomName + " room this week:",
    "",
    ...lines,
    "",
    "Open the room: " + roomLink(slug),
    "",
    "You get this on Mondays when something is waiting. To stop it, open the room, go to Team, and turn your emails off.",
  ].join("\n");
}

// The Monday pass. Returns how many notes went.
async function mondayPass(now = new Date()) {
  if (!canSend()) return 0;
  const sb = getSupabase();
  if (!sb) return 0;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", hour12: false }).formatToParts(now);
  const day = parts.find((p) => p.type === "weekday").value;
  const hour = Number(parts.find((p) => p.type === "hour").value) % 24;
  if (day !== "Mon" || hour < 8 || hour >= 11) return 0;
  const { data: rooms, error } = await sb.from("workspaces").select("slug,name,status,emails_on").eq("emails_on", true).eq("status", "active");
  if (error) {
    if (!notSetUp(error)) console.warn("[workspace-mail] rooms:", error.message);
    return 0;
  }
  const weekAgo = new Date(now.getTime() - 6 * 24 * 3600 * 1000).toISOString();
  const today = Q.etDate(now);
  let sent = 0;
  for (const room of rooms || []) {
    const { data: people, error: e2 } = await sb.from("workspace_members").select("id,email,role,status,emails,last_digest_at").eq("workspace", room.slug).eq("status", "active").eq("emails", "weekly");
    if (e2) continue;
    const due = (people || []).filter((p) => p.role !== "viewer" && (!p.last_digest_at || p.last_digest_at < weekAgo));
    if (!due.length) continue;
    let w;
    try {
      w = await waitingFor(sb, room.slug, today);
    } catch (e) {
      console.warn("[workspace-mail] counts:", e && e.message);
      continue;
    }
    if (!w.tasks && !w.answered && !w.decisions) continue;
    for (const p of due) {
      // Marked first: a failed send waits for next week rather than repeating every hour.
      const { error: e3 } = await sb.from("workspace_members").update({ last_digest_at: now.toISOString() }).eq("id", p.id);
      if (e3) continue;
      try {
        const r = await send({ to: p.email, subject: room.name + ": what's waiting this week", text: digestText(room.name, room.slug, w), pool: "other" });
        if (r && r.sent) sent++;
      } catch (e) {
        console.warn("[workspace-mail] monday note failed:", mailer.errorCode ? mailer.errorCode(e) : "error");
      }
    }
  }
  return sent;
}

// After Kyron replies to a request: tell whoever raised it, once an hour at most.
async function answered(sb, room, request, now = new Date()) {
  if (!canSend() || !room || room.emails_on !== true || !request || !request.id) return false;
  const { data: rq, error: e0 } = await sb.from("workspace_requests").select("id,raised_by,answer_mailed_at").eq("id", request.id).maybeSingle();
  if (e0 || !rq || !rq.raised_by) return false;
  if (rq.answer_mailed_at && now - new Date(rq.answer_mailed_at) < 3600 * 1000) return false;
  const { data: m } = await sb.from("workspace_members").select("email,emails,status").eq("workspace", room.slug).eq("email", rq.raised_by).maybeSingle();
  if (!m || m.status !== "active" || m.emails === "off") return false;
  const { error } = await sb.from("workspace_requests").update({ answer_mailed_at: now.toISOString() }).eq("id", request.id);
  if (error) return false;
  try {
    const r = await send({ to: m.email, subject: room.name + ": Kyron answered your request", text: ["Kyron answered a request you raised in the " + room.name + " room.", "", "Read it: " + roomLink(room.slug) + "", "", "To stop these, open the room, go to Team, and turn your emails off."].join("\n"), pool: "other" });
    return !!(r && r.sent);
  } catch (e) {
    console.warn("[workspace-mail] answered note failed:", mailer.errorCode ? mailer.errorCode(e) : "error");
    return false;
  }
}

async function signinLink(email, token) {
  return send({
    to: email,
    subject: "Your sign-in link for your campaign room",
    text: ["Here's your link to sign in to your campaign room. It works once, for 15 minutes:", "", roomsUrl() + "/room#signin-" + token, "", "If you didn't ask for it, ignore this email: nothing happens until the link is opened."].join("\n"),
    pool: "other",
  });
}

let timer = null;
function start() {
  if (env("WORKSPACE_MAIL_WORKER").toLowerCase() === "off" || timer) return;
  const run = () => mondayPass().catch((e) => console.warn("[workspace-mail] pass failed:", e && e.message));
  setTimeout(run, 90 * 1000).unref();
  timer = setInterval(run, 30 * 60 * 1000);
  timer.unref();
}

module.exports = { featureOn, canSend, roomsUrl, roomLink, waitingFor, digestText, mondayPass, answered, signinLink, start, _setSender };
