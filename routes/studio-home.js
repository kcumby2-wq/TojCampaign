// The Studio's front page (public/admin/agents.html, public/admin/studio.js):
// what waits in each client room, every agent and how it's doing, and today's
// runs on one clock. Staff only, read only; the slate's pieces come from
// /api/slate.
//
//   GET /api/studio-home      to_rate is what is left of today's picks (utils/studio-pick.js)

"use strict";

const express = require("express");
const { requireStaff } = require("../utils/staff");
const { getSupabase } = require("../utils/supabase");
const A = require("../utils/cos-agents");
const DAY = require("../utils/studio-day");
const slateRoutes = require("./studio-slate");

const router = express.Router();
router.use(requireStaff);

const AGENT_COLS = "id,kind,name,area,schedule,job,alone,asks,never,state,notifies,last_run_at,last_status,next_run_at,open_href,synced_at,fails";
const missing = (e) => !!e && (e.code === "42P01" || e.code === "PGRST205" || /does not exist|Could not find the table|schema cache/i.test(String(e.message || "")));
// One part that can't be read never takes the page down: it comes back empty
// and is named in `unread`, so the page can say so.
async function read(name, unread, q) {
  try {
    const { data, error } = await q();
    if (!error) return data || [];
    if (!missing(error)) console.error("[studio-home]", name, error.message);
  } catch (e) { console.error("[studio-home]", name, e && e.message); }
  unread.push(name);
  return [];
}

router.get("/", (req, res) => home(req, res).catch((e) => {
  console.error("[studio-home]", e && e.message);
  if (!res.headersSent) res.status(500).json({ error: "server_error" });
}));

async function home(req, res) {
  const sb = getSupabase();
  if (!sb) return res.status(503).json({ error: "supabase_unavailable" });
  const now = new Date(), today = DAY.eastern(now.getTime()).ymd, unread = [];
  const [agents, spaces, films, asks, slate, posts, made, picks, decisions] = await Promise.all([
    read("agents", unread, () => sb.from("cos_agents").select(AGENT_COLS).limit(500)),
    read("rooms", unread, () => sb.from("workspaces").select("slug,name,kind,studio_on").eq("status", "active").order("name")),
    read("films", unread, () => sb.from("workspace_reviews").select("id,workspace,title,status,cleared_at,created_at").in("status", ["review", "approved"]).order("created_at", { ascending: false }).limit(1000)),
    read("requests", unread, () => sb.from("workspace_requests").select("workspace,status").in("status", ["open"]).limit(1000)),
    read("slate", unread, () => sb.from("slate_settings").select("key,value").limit(20)),
    read("posts", unread, () => sb.from("slate_pieces").select("id,title,lane,status,publish_at,posted_at").in("status", ["scheduled", "posted"]).limit(1000)),
    read("made", unread, () => sb.from("slate_pieces").select("id,made_at").eq("day", today).limit(200)),
    read("waiting", unread, async () => ({ data: [await slateRoutes.today(sb)] })),
    read("decisions", unread, () => sb.from("cos_queue").select("ask").eq("status", "waiting").limit(500)),
  ]);
  const set = Object.fromEntries(slate.map((r) => [r.key, r.value || {}]));
  // What the Studio saw for itself today, ahead of the next check of the list.
  const seen = [];
  if (set.sync && set.sync.at) seen.push({ fits: /studio desk/i, at: [Date.parse(set.sync.at)] });
  if (made.length) seen.push({ fits: /slate run a/i, at: made.map((p) => Date.parse(p.made_at)).filter(Number.isFinite) });
  const waits = films.filter((f) => f.status === "approved" || !f.cleared_at);
  const room = (w) => {
    const mine = waits.filter((f) => f.workspace === w.slug);
    return { slug: w.slug, name: w.name, kind: w.kind || null, studio_on: !!w.studio_on, films: mine.length, titles: mine.slice(0, 4).map((f) => f.title), requests: asks.filter((r) => r.workspace === w.slug).length };
  };
  const list = A.view(agents.filter((a) => a.state !== "gone"), now);
  res.json({
    now: now.toISOString(), today, tz: DAY.TZ, unread,
    rooms: spaces.map(room).sort((a, b) => b.films + b.requests - (a.films + a.requests) || a.name.localeCompare(b.name)),
    agents: list.agents.map((a) => ({ ...a, track: DAY.trackOf(a) })), counts: list.counts, needs_you: list.needs_you, synced_at: list.synced_at, stale: list.stale,
    tracks: DAY.TRACKS, runs: DAY.runs(agents, now, seen), made_today: made.length, to_rate: picks.length ? picks[0].left : 0, decisions: decisions.length,
    posts: posts.map((p) => ({ id: p.id, title: p.title, lane: p.lane, posted: p.status === "posted", at: p.status === "posted" ? p.posted_at : p.publish_at })).filter((p) => p.at && DAY.eastern(Date.parse(p.at)).ymd === today).map((p) => ({ ...p, minutes: DAY.eastern(Date.parse(p.at)).minutes })),
    windows: (set.posting && Array.isArray(set.posting.windows) ? set.posting.windows : []).filter((w) => /^\d{2}:\d{2}$/.test(w)),
  });
}

module.exports = router;
