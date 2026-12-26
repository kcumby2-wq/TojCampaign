/* The Agents room in the TOJ app (TOJ OS blueprint, step 2). Staff only,
 * like the Action Queue. The API is routes/cos-agents.js (migration 051).
 *
 *   #agents          every agent: the ones that failed or missed a run
 *                    first, then the rest by their next run, then paused,
 *                    the admin site's consoles, and deleted ones
 *   #agent/<id>      one agent: its job, what it does alone, what it asks
 *                    you first, what it never does, its last and next run
 *
 * Read only. The "Agents room sync" scheduled task fills the list each
 * night from the scheduled tasks themselves (docs/cos-agents.md).
 */
(function () {
  "use strict";
  var T = function () { return window.TOJ; };
  var h = function (s) { return T().h(s); };
  var TONE = { bad: "bad", warn: "warn", ok: "ok", info: "", muted: "" };
  var MSG = {
    staff_only: "The Agents room is for Kyron and his staff.",
    not_set_up: "The Agents room isn't set up on the server yet (migration 051).",
    supabase_unavailable: "The server can't reach its database right now.",
    not_found: "That agent isn't in the list.",
  };
  function say(e) {
    if (e && (e.status === 401 || e.status === 403)) return MSG.staff_only;
    var code = e && e.data && e.data.error;
    return (code && MSG[code]) || (e && e.message) || "Something went wrong.";
  }
  function when(v) {
    if (!v) return "";
    var d = new Date(v), now = new Date();
    var time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    if (d.toDateString() === now.toDateString()) return "today " + time;
    return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) + " " + time;
  }
  function badge(a) { return '<span class="badge ' + (TONE[a.tone] || "") + '">' + h(a.label) + "</span>"; }
  function head(back, title) { return T().backBtn(back[0], back[1]) + '<h1 class="title">' + h(title) + "</h1>"; }
  function page(back, title, body) { T().show("today", '<div class="screen"><div>' + head(back, title) + "</div>" + body + "</div>"); }

  async function agents() {
    var t = T(), back = ["#room/agents", "Agents"];
    page(back, "All agents", '<div class="spin"></div>');
    var d;
    try { d = await t.api("/api/cos-agents"); } catch (e) { if (e.stale) throw e; return page(back, "All agents", '<p class="body err">' + h(say(e)) + "</p>"); }
    if (!d.set_up) return page(back, "All agents", '<p class="body">' + h(MSG.not_set_up) + "</p>");
    var c = d.counts || {};
    var sum = [];
    if (d.needs_you) sum.push(d.needs_you + (d.needs_you === 1 ? " needs you" : " need you"));
    if (c.retry) sum.push(c.retry + " failed once and will run again");
    sum.push((c.ok || 0) + " running fine");
    if (c.paused) sum.push(c.paused + " paused");
    var lede = '<p class="lede">' + h(sum.join(" · ")) + "</p>";
    var stale = d.stale ? '<p class="body" style="color:var(--warn)">' + h(d.synced_at ? "This list was last updated " + when(d.synced_at) + ". The sync may have missed a run." : "The sync hasn't filled this list yet. Only the admin site's consoles show until it runs.") + "</p>" : "";
    var rows = (d.agents || []).map(function (a) {
      var sub = [a.area, a.schedule].filter(Boolean).join(" · ");
      var next = a.kind === "scheduled" && a.next_run_at && a.health !== "paused" && a.health !== "gone" ? " · next " + when(a.next_run_at) : "";
      return '<a class="li" href="#agent/' + encodeURIComponent(a.id) + '"><div class="grow"><div class="name" style="font-size:15.5px">' + h(a.name) + '</div><div class="sub">' + h(sub + next) + "</div></div>" + badge(a) + t.I.chev + "</a>";
    }).join("");
    page(back, "All agents", "<div>" + lede + stale + "</div>" + (rows ? '<div class="list">' + rows + "</div>" : '<p class="empty">No agents yet.</p>') +
      '<p class="sub" style="margin:0">Hard rules 1–6 are never pre-approved: sending or posting, money, merges and deploys, consent and minors, deletes, secrets and settings.</p>');
  }

  function block(label, text, color) {
    if (!text) return "";
    return '<section class="card"><div style="font:700 12px/1.2 var(--text);letter-spacing:.06em;text-transform:uppercase;color:' + color + '">' + h(label) + '</div><p class="body" style="margin:6px 0 0;color:var(--ink)">' + h(text) + "</p></section>";
  }

  async function agent(id) {
    var t = T(), back = ["#agents", "All agents"];
    page(back, "Agent", '<div class="spin"></div>');
    var d;
    try { d = await t.api("/api/cos-agents/" + encodeURIComponent(id)); } catch (e) { if (e.stale) throw e; return page(back, "Agent", '<p class="body err">' + h(say(e)) + "</p>"); }
    if (!d.set_up) return page(back, "Agent", '<p class="body">' + h(MSG.not_set_up) + "</p>");
    var a = d.agent;
    var facts = [];
    if (a.schedule) facts.push(["Schedule", a.schedule]);
    if (a.area) facts.push(["Area", a.area]);
    if (a.kind === "scheduled") {
      facts.push(["Last run", a.last_run_at ? when(a.last_run_at) + (a.last_status === "failed" ? " · failed" : a.last_status === "running" ? " · running" : "") : "Not yet"]);
      if (a.next_run_at && a.health !== "paused" && a.health !== "gone") facts.push(["Next run", when(a.next_run_at)]);
      facts.push(["Tells you", a.notifies ? "Yes, on your phone" : "Only through the queue"]);
    }
    var factRows = facts.map(function (f) { return '<div class="row" style="justify-content:space-between;padding:10px 0;border-bottom:1px solid #1E2C40"><span class="sub">' + h(f[0]) + '</span><span class="body" style="margin:0;color:var(--ink);text-align:right">' + h(f[1]) + "</span></div>"; }).join("");
    var open = a.open_href ? '<a class="btn soft" href="' + h(a.open_href) + '" target="_blank" rel="noopener">Open the console</a>' : "";
    var fix = a.health === "failed" || a.health === "late" ? '<p class="body" style="color:var(--warn)">' + h(a.health === "failed" ? "Its last run failed. Open the task's last session in Claude to see why, or ask Claude to rerun it." : "It missed its last run time. Check it's still on in your scheduled tasks.") + "</p>" : "";
    page(back, a.name, '<div class="row" style="gap:8px;flex-wrap:wrap">' + badge(a) + "</div>" + fix +
      (a.job ? '<p class="lede" style="margin:0">' + h(a.job) + "</p>" : "") +
      block("Does alone", a.alone, "var(--ok)") + block("Asks you first", a.asks, "var(--gold-ink)") + block("Never", a.never, "var(--bad)") +
      (factRows ? '<section class="card">' + factRows + "</section>" : "") + open);
  }

  window.TOJScreens = Object.assign(window.TOJScreens || {}, { agents: agents, agent: agent });
})();
