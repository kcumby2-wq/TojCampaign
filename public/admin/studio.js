// The TOJ Studio page (agents.html): one place for the Creative Studio, the
// Slate and the agents.
//
//   #now       Kyron's part of the day, what waits in the rooms, and the line:
//              the ten steps from footage to a post, or today's runs
//   #rate      the Slate (slate.js); also #posting #held #consent #settings
//   #rooms     every client room
//   #agents    every agent, and running one by hand; #agents/<id> opens one
//
// Reads /api/studio-home (rooms, agents, today's runs) and /api/slate (the
// pieces). Only Kyron gets in. Nothing here posts anything.
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var view = $("view"), H = null, V = "", picked = "", track = "line", af = "", aq = "", loadedAt = 0, poll = 0;
  var RATE = ["rate", "posting", "held", "consent", "settings"], TITLES = { now: "TOJ Studio", rooms: "Rooms | TOJ Studio", agents: "Agents | TOJ Studio" };
  var run = { role: "", task: "", client: "", out: null, busy: false, roles: null };

  function el(t, c, x) { var n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = String(x); return n; }
  function btn(x, c, fn) { var b = el("button", c, x); b.type = "button"; b.addEventListener("click", fn); return b; }
  function link(x, href, c) { var a = el("a", c || "lk", x); a.href = href; return a; }
  function many(n, one, more) { return n + " " + (n === 1 ? one : more); }
  function get(p) { return fetch(p, { credentials: "same-origin" }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { status: r.status, data: d }; }); }); }
  function hm(m) { var h = Math.floor(m / 60); return (h % 12 || 12) + ":" + String(m % 60).padStart(2, "0") + (h < 12 ? " AM" : " PM"); }
  function when(iso) { return iso ? new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""; }
  function nowMinutes() { var p = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date()), o = {}; p.forEach(function (x) { o[x.type] = Number(x.value); }); return o.hour * 60 + o.minute; }
  // "Slate run A (pieces 1-15)" is "Slate run A" where there's little room.
  function short(n) { return String(n || "").replace(/\s*\([^)]*\)/g, ""); }

  // ── Coming in ─────────────────────────────────────────────────────────
  StudioBar.draw($("bar"), { on: "now", find: palette, rooms: true, out: function () { fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).then(function () { location.reload(); }); } });
  function start() {
    return Promise.all([Slate.load(), get("/api/studio-home")]).then(function (r) {
      var out = r[0].status === 401 || r[1].status === 401;
      $("si").hidden = !out; view.hidden = out; if (out) { StudioBar.counts({}); $("si-email").focus(); return; }
      if (r[1].status !== 200) { say(r[1].status === 403 ? "This page is Kyron’s. Sign out, then sign in with his account." : "The Studio isn’t answering. Try again in a minute."); return; }
      H = r[1].data; H.slate = r[0].status === 200 ? null : Slate.why(r[0]); loadedAt = Date.now(); tally(); route();
      clearInterval(poll); poll = setInterval(refresh, 120000);
    }, function () { say("The Studio isn’t answering. Check your connection, then reload."); });
  }
  function say(x) { view.textContent = ""; var p = el("section", "pn"); p.appendChild(el("p", "big", x)); view.appendChild(p); }
  function toRate() { return H.slate ? H.to_rate : Slate.count("rate"); }
  function tally() { StudioBar.counts({ rate: toRate(), rooms: H.rooms.reduce(function (n, r) { return n + r.films + r.requests; }, 0), agents: H.needs_you }); }
  // Fresh rooms, agents and runs, without touching what he's typing or rating.
  function refresh() {
    if (document.hidden) return;
    get("/api/studio-home").then(function (r) { if (r.status !== 200) return; var s = H.slate; H = r.data; H.slate = s; loadedAt = Date.now(); tally(); if (V === "now") { side(); if (track !== "line") line(); } }).catch(function () {});
    // The pieces didn't come the first time (a restart, a dropped connection): ask again.
    if (H.slate) Slate.load().then(function (r) { if (r.status === 200) { H.slate = null; tally(); if (V !== "agents" && V !== "rooms") route(); } }).catch(function () {});
  }
  document.addEventListener("visibilitychange", function () { if (!document.hidden && H && Date.now() - loadedAt > 60000) refresh(); });
  $("si").addEventListener("submit", function (e) {
    e.preventDefault(); $("si-msg").textContent = "";
    fetch("/api/auth/login", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: $("si-email").value, password: $("si-pw").value }) }).then(function (r) { if (r.ok) { $("si-pw").value = ""; start(); } else $("si-msg").textContent = r.status === 401 ? "That email and password don’t match." : r.status === 429 ? "Too many tries. Wait a few minutes." : "Couldn’t sign in. Try again."; }, function () { $("si-msg").textContent = "Couldn’t sign in. Check your connection."; });
  });

  function route() {
    if (!H) return;
    var h = decodeURIComponent(location.hash.slice(1)), id = h.split("/")[1] || "", q = new URLSearchParams(location.search), to = h.split("/")[0];
    Slate.leave(); view.textContent = ""; window.scrollTo(0, 0);
    if (RATE.indexOf(to) >= 0) { V = "rate"; var host = el("div"); view.appendChild(host); if (H.slate) { host.className = "pn"; host.appendChild(el("p", "big", H.slate)); } else Slate.show(host, to, q.get("lane") || undefined); }
    else if (to === "rooms") { V = "rooms"; rooms(); }
    else if (to === "agents") { V = "agents"; picked = id; if (q.get("client") && !run.client) run.client = q.get("client"); agents(); }
    else { V = "now"; now(); }
    StudioBar.at(V); title();
  }
  function title() { document.title = V === "rate" ? (toRate() || "Nothing") + " to rate | TOJ Studio" : TITLES[V]; }
  window.addEventListener("hashchange", route);
  Slate.onChange(function (what) { if (!H) return; tally(); title(); if (what === "line" && V === "now" && track === "line") line(); });
  Slate.onMove(function (v) { if (V === "rate") history.replaceState(null, "", location.pathname + location.search + "#" + v); });

  // ── Now ───────────────────────────────────────────────────────────────
  var sideBox, lineBox;
  function now() {
    var g = el("div", "now"), d = el("section", "pn"), part = el("div"); d.setAttribute("aria-label", "Your part today"); d.appendChild(part); g.appendChild(d); sideBox = el("aside", "now-side"); g.appendChild(sideBox); lineBox = el("section", "pn now-line"); g.appendChild(lineBox); view.appendChild(g);
    if (H.slate) part.appendChild(el("p", "big", H.slate)); else Slate.part(part, rest);
    side(); line();
  }
  // What else is open once his part is done.
  function rest() { return H.rooms.filter(function (r) { return r.films; }).map(function (r) { return { text: "Review films in " + r.name, note: many(r.films, "film", "films"), href: roomLink(r) }; }).concat(H.decisions ? [{ text: "Answer the Action Queue", note: many(H.decisions, "decision", "decisions"), href: "/admin/action-queue.html" }] : []); }
  function waits(r) { return [r.films ? many(r.films, "film", "films") : "", r.requests ? many(r.requests, "request", "requests") : ""].filter(Boolean).join(", "); }
  function roomLink(r) { return "/admin/workspace.html" + (r.films ? "?tab=review" : r.requests ? "?tab=requests" : "") + "#" + encodeURIComponent(r.slug); }
  function side() {
    sideBox.textContent = "";
    var a = el("section", "pn"), t = el("div", "pn-top"); t.appendChild(el("h2", null, "Rooms")); t.appendChild(link("All rooms", "#rooms")); a.appendChild(t);
    if (!H.rooms.length) a.appendChild(el("p", "quiet", "No rooms yet."));
    H.rooms.forEach(function (r) { var w = el("a", "wt"), h = el("div", "h"); w.href = roomLink(r); h.appendChild(el("span", null, r.name)); h.appendChild(el("b", waits(r) ? "" : "none", waits(r) || "Clear")); w.appendChild(h); if (r.titles.length) w.appendChild(el("p", null, r.titles[0])); a.appendChild(w); });
    sideBox.appendChild(a);
    var b = el("section", "pn"), bad = H.agents.filter(function (x) { return x.health === "failed" || x.health === "late"; }), u = el("div", "pn-top"); u.appendChild(el("h2", null, bad.length ? many(bad.length, "agent needs a look", "agents need a look") : "Agents")); u.appendChild(link("All agents", "#agents")); b.appendChild(u);
    var again = H.counts.retry || 0;
    if (!bad.length && !again) b.appendChild(el("p", "quiet", "Every agent’s last run went fine."));
    // The Studio's own agents come first: they hold up the work on this page.
    bad.sort(function (x, y) { return (y.track ? 1 : 0) - (x.track ? 1 : 0); }).slice(0, 4).forEach(function (x) { var w = el("a", "wt"), h = el("div", "h"); w.href = "#agents/" + x.id; h.appendChild(el("span", null, short(x.name))); w.appendChild(h); w.appendChild(el("p", "ag-say", x.label + (x.last_run_at ? ", " + when(x.last_run_at) : "") + (x.next_run_at && Date.parse(x.next_run_at) > Date.now() ? ". Runs again " + when(x.next_run_at) : ""))); b.appendChild(w); });
    if (again) b.appendChild(el("p", "quiet", many(again, "agent", "agents") + " failed once and " + (again === 1 ? "runs" : "run") + " again " + (again === 1 ? "by itself" : "by themselves") + ". You only hear about " + (again === 1 ? "it" : "one") + " if it fails twice."));
    sideBox.appendChild(b);
  }

  // The line: from footage to a post in ten steps, who does each one, and the
  // one place work is piling up.
  var GO = { consent: "#consent", yes: "#rate", post: "#posting", pick: "#rate", learn: "#settings" };
  function modes() {
    var sg = el("div", "sg"); [["line", "The line"], ["studio", "Studio runs"], ["all", "Every agent"]].forEach(function (k) { var b = btn(k[1], null, function () { track = k[0]; picked = ""; line(); }); b.setAttribute("aria-pressed", track === k[0]); sg.appendChild(b); });
    sg.setAttribute("role", "group"); sg.setAttribute("aria-label", "Show"); return sg;
  }
  function steps(L) {
    lineBox.textContent = ""; var top = el("div", "pn-top"), key = el("div", "tl-key"), h = el("h2", null, "The line"), ol = el("ol", "ln"), foot = el("div", "ln-foot"), both = L.steps.filter(function (s) { return s.who === "both"; });
    h.style.cssText = "color:var(--light);margin-right:6px"; key.appendChild(h); [["Agents", ""], ["You", "k-you"]].concat(both.length ? [["Shared", "k-both"]] : []).forEach(function (k) { key.appendChild(el("span", k[1], k[0])); }); top.appendChild(key); top.appendChild(modes()); lineBox.appendChild(top);
    L.steps.forEach(function (s) {
      var li = el("li", s.who + (L.stuck && L.stuck.id === s.id ? " stuck" : "")), to = GO[s.id], w = el(to ? "a" : "div"); if (to) w.href = to;
      w.appendChild(el("h3", null, s.name)); w.appendChild(el("b", null, s.n.toLocaleString("en-US"))); w.appendChild(el("p", null, s.say)); if (li.classList.contains("stuck")) w.appendChild(el("em", null, "Piling up here")); li.appendChild(w); ol.appendChild(li);
    });
    lineBox.appendChild(ol); var more = Slate.learned();
    foot.appendChild(el("p", null, L.alone + " of " + L.of + " steps run without you" + (both.length ? ". You share posting until every lane has an account" : "") + "."));
    if (L.stuck) foot.appendChild(el("p", "fix", L.stuck.say)); if (more.length) foot.appendChild(el("p", null, "What your answers say so far: yes to " + more.slice(0, 3).map(function (x) { return x.yes + " of " + x.of + " " + x.what; }).join(", ") + ".")); lineBox.appendChild(foot);
  }

  // The day: every run on one clock, gold where it is now.
  var SAYS = { next: "Still to come today.", ok: "Ran today and went fine.", failed: "Ran today and failed.", running: "Running now.", waiting: "Its time has passed. Its report comes in at the next check: 2:47 AM, 10:47 AM or 4:47 PM.", missed: "It was due and hadn’t run when the list was last checked." };
  function line() {
    if (track === "line") { var L = H.slate ? null : Slate.line(); if (L) return steps(L); track = "studio"; }
    var keep = lineBox.querySelector(".tl") ? lineBox.querySelector(".tl").scrollLeft : null; lineBox.textContent = "";
    var top = el("div", "pn-top"), left = el("div", "tl-key"); left.appendChild(el("h2", null, "Today, Eastern time")); left.firstChild.style.cssText = "color:var(--light);margin-right:6px";
    [["Ran", ""], ["Report due", "k-wait"], ["To come", "k-next"], ["Needs a look", "k-fix"]].forEach(function (k) { left.appendChild(el("span", k[1], k[0])); });
    top.appendChild(left); top.appendChild(modes()); lineBox.appendChild(top);
    var box = el("div", "tl"), g = el("div", "tl-in"), nm = el("div", "nm hd"), hr = el("div", "hr"); box.tabIndex = 0; box.setAttribute("role", "group"); box.setAttribute("aria-label", "Today’s runs");
    g.appendChild(nm); for (var h = 0; h < 24; h += 3) { var s = el("span", null, (h % 12 || 12) + (h < 12 ? " AM" : " PM")); s.style.left = h / 24 * 100 + "%"; hr.appendChild(s); } g.appendChild(hr); box.appendChild(g); lineBox.appendChild(box);
    var wide = Math.max(980, lineBox.clientWidth - 40) - 112, rows = track === "studio" ? H.tracks.map(function (t) { return { id: t.id, name: t.name, runs: H.runs.filter(function (r) { return r.track === t.id; }) }; }) : areas();
    rows.forEach(function (t) {
      var cues = t.runs.map(function (r) { return { m: r.minutes, text: short(r.name), kind: r.state, run: r }; });
      if (t.id === "post") {
        H.posts.forEach(function (p) { cues.push({ m: p.minutes, text: p.title, kind: "post", tip: (p.posted ? "Posted " : "Posts ") + hm(p.minutes) + ": " + p.title }); });
        H.windows.forEach(function (w) { var m = Number(w.slice(0, 2)) * 60 + Number(w.slice(3)); if (!cues.some(function (c) { return c.kind === "post" && Math.abs(c.m - m) < 20; })) cues.push({ m: m, text: "Post slot", kind: "slot", tip: "Open post slot, " + hm(m) }); });
      }
      if (!cues.length) { if (track !== "studio") return; }
      cues.sort(function (a, b) { return a.m - b.m; });
      // Names that would sit on top of each other drop to the next line down.
      var ends = [], deep = 1, name = el("div", "nm", t.name), lane = el("div", "tr");
      cues.forEach(function (c) {
        var x = c.m / 1440 * wide, w = Math.min(168, 26 + c.text.length * 7), i = 0; while (i < 5 && ends[i] !== undefined && ends[i] > x) i++; if (i === 5) { i = ends.indexOf(Math.min.apply(null, ends)); w = 26; }
        ends[i] = x + w + 4; deep = Math.max(deep, i + 1);
        var n = c.run ? btn(c.text, "cue " + c.kind, function () { picked = picked === c.run.id + c.run.at ? "" : c.run.id + c.run.at; mark(); }) : el("span", "cue " + c.kind, c.text);
        n.title = c.tip || hm(c.m) + ", " + c.run.name; n.style.left = c.m / 1440 * 100 + "%"; n.style.top = 5 + i * 32 + "px"; n.style.width = w + "px"; if (x + w > wide) n.style.transform = "translateX(" + (wide - x - w) + "px)";
        if (c.run) { n.setAttribute("aria-label", c.run.name + ", " + hm(c.m) + ". " + SAYS[c.kind]); n.dataset.k = c.run.id + c.run.at; }
        lane.appendChild(n);
      });
      lane.style.height = 6 + deep * 32 + "px"; if (!cues.length) lane.setAttribute("aria-label", "Nothing today"); g.appendChild(name); g.appendChild(lane);
    });
    var head = el("div", "tl-now"), bar = el("i"), flag = el("b"); head.appendChild(bar); head.appendChild(flag); g.appendChild(head); head.id = "tl-head"; place();
    lineBox.appendChild(el("div", "about")).hidden = true; mark();
    var x = 112 + nowMinutes() / 1440 * (g.offsetWidth - 112); box.scrollLeft = keep == null ? x - box.clientWidth / 2 : keep;
    if (H.stale) { var st = el("p", "note", H.synced_at ? "The agent list was last checked " + when(H.synced_at) + ", so these may be out of date." : "The agent list hasn’t come in yet."); st.style.marginTop = "2px"; lineBox.appendChild(st); }
  }
  function areas() { var by = {}; H.runs.forEach(function (r) { (by[r.area] = by[r.area] || []).push(r); }); return Object.keys(by).sort().map(function (k) { return { id: k, name: k, runs: by[k] }; }); }
  function place() { var h = $("tl-head"); if (!h) return; var m = nowMinutes(), p = m / 1440 * 100; h.firstChild.style.left = p + "%"; var f = h.lastChild; f.textContent = hm(m); if (p > 90) { f.style.left = "auto"; f.style.right = 100 - p + "%"; } else { f.style.right = "auto"; f.style.left = p + "%"; } }
  setInterval(place, 15000);
  function mark() {
    var box = lineBox.querySelector(".about"), r = H.runs.find(function (x) { return x.id + x.at === picked; });
    [].forEach.call(lineBox.querySelectorAll(".cue[data-k]"), function (c) { c.setAttribute("aria-pressed", c.dataset.k === picked); });
    box.textContent = ""; box.hidden = !r; if (!r) return;
    var a = H.agents.find(function (x) { return x.id === r.id; }) || {}, d = el("div"); d.appendChild(el("h3", null, a.name || r.name)); d.appendChild(el("p", "tm", hm(r.minutes) + " Eastern. " + SAYS[r.state])); if (a.job) d.appendChild(el("p", null, a.job)); box.appendChild(d);
    [["Does on its own", a.alone], ["Asks you first", a.asks], ["Never does", a.never]].forEach(function (x) { if (!x[1]) return; var c = el("div"); c.appendChild(el("h4", null, x[0])); c.appendChild(el("p", null, x[1])); box.appendChild(c); });
  }

  // ── Rooms ─────────────────────────────────────────────────────────────
  function rooms() {
    var g = el("div", "pg"), p = el("section", "pn"), t = el("div", "pn-top"); t.appendChild(el("h1", "big", "Rooms")); t.appendChild(link("Add a room", "/admin/workspace.html#new")); p.appendChild(t);
    H.rooms.forEach(function (r) {
      var x = el("article", "rm"), a = el("div"), ul = el("ul"); a.appendChild(el("h2", null, r.name)); a.appendChild(el("p", waits(r) ? "c" : "c none", waits(r) ? waits(r) + " waiting on you" : "Nothing waiting on you")); x.appendChild(a);
      r.titles.forEach(function (f) { ul.appendChild(el("li", null, f)); }); if (r.films > r.titles.length) ul.appendChild(el("li", "quiet", "and " + (r.films - r.titles.length) + " more")); x.appendChild(ul);
      x.appendChild(link(r.films ? "Review the films" : "Open the room", roomLink(r), "bt" + (r.films ? " go" : ""))); p.appendChild(x);
    });
    if (!H.rooms.length) p.appendChild(el("p", "quiet", "No rooms yet."));
    g.appendChild(p); view.appendChild(g);
  }

  // ── Agents ────────────────────────────────────────────────────────────
  function agents() {
    var g = el("div", "pg two"), l = el("section", "pn"), r = el("section", "pn"), t = el("div", "pn-top"), bad = H.needs_you; t.appendChild(el("h1", "big", "Agents")); if (H.synced_at) t.appendChild(el("p", null, "List checked " + when(H.synced_at) + " Eastern")); l.appendChild(t);
    var tools = el("div", "ag-tools"), sg = el("div", "sg"), find = el("input", "fd"), list = el("div", "ag"); sg.setAttribute("role", "group"); sg.setAttribute("aria-label", "Show");
    [["", "All"], ["bad", "Need a look"], ["studio", "The Studio"]].forEach(function (k) { var b = btn(k[1], null, function () { af = k[0]; [].forEach.call(sg.children, function (c) { c.setAttribute("aria-pressed", c === b); }); draw(); }); b.setAttribute("aria-pressed", af === k[0]); if (k[0] === "bad" && bad) b.appendChild(el("b", null, bad)); sg.appendChild(b); });
    find.type = "search"; find.placeholder = "Find an agent"; find.setAttribute("aria-label", "Find an agent"); find.value = aq; find.addEventListener("input", function () { aq = find.value; draw(); });
    tools.appendChild(sg); tools.appendChild(find); l.appendChild(tools); l.appendChild(list); g.appendChild(l); g.appendChild(r); view.appendChild(g); draw(); panel();
    function draw() {
      list.textContent = ""; var q = aq.trim().toLowerCase(), by = {}, shown = H.agents.filter(function (a) { return a.kind === "scheduled" && (af !== "bad" || a.health === "failed" || a.health === "late") && (af !== "studio" || a.track) && (!q || (a.name + " " + a.area + " " + (a.job || "")).toLowerCase().indexOf(q) >= 0); });
      shown.forEach(function (a) { var k = a.area || "Other"; (by[k] = by[k] || []).push(a); });
      Object.keys(by).sort().forEach(function (k) {
        list.appendChild(el("h3", null, k)); by[k].forEach(function (a) {
          var b = btn(null, "ag-row " + a.tone, function () { picked = a.id; history.replaceState(null, "", location.pathname + location.search + "#agents/" + a.id); [].forEach.call(list.querySelectorAll(".ag-row"), function (x) { x.setAttribute("aria-pressed", x === b); }); panel(); if (r.getBoundingClientRect().top > innerHeight * .8) r.scrollIntoView({ block: "start" }); });
          b.setAttribute("aria-pressed", picked === a.id); b.appendChild(el("i")); b.appendChild(el("b", null, a.name)); b.appendChild(el("span", null, (a.schedule || "").replace(/ Eastern$/, ""))); b.appendChild(el("em", null, a.label)); list.appendChild(b);
        });
      });
      if (!shown.length) list.appendChild(el("p", "quiet", af === "bad" && !q ? "Every agent’s last run went fine." : "No agent matches that."));
    }
    function panel() {
      r.textContent = ""; var a = H.agents.find(function (x) { return x.id === picked; });
      if (a) {
        var top = el("div", "pn-top"); top.appendChild(el("h2", "big", a.name)); r.appendChild(top); var w = el("div", "who"), f = function (h, x) { if (!x) return; var d = el("div"); d.appendChild(el("h4", null, h)); d.appendChild(el("p", null, x)); w.appendChild(d); };
        var s = el("p", "note" + (a.tone === "bad" || a.tone === "warn" ? " fix" : ""), a.label + (a.last_run_at ? ". Last run " + when(a.last_run_at) + "." : ".") + (a.next_run_at ? " Next " + when(a.next_run_at) + "." : "")); r.appendChild(s); s.style.marginBottom = "14px";
        f("What it’s for", a.job); f("Does on its own", a.alone); f("Asks you first", a.asks); f("Never does", a.never); f("When", a.schedule); r.appendChild(w);
        var back = btn("Run an agent by hand instead", "lk", function () { picked = ""; history.replaceState(null, "", location.pathname + location.search + "#agents"); route(); }); back.style.marginTop = "20px"; r.appendChild(back); return;
      }
      byHand(r);
    }
  }

  // Running one of the TOJ roles by hand (routes/agents.js): hand it a task,
  // and read what it wrote.
  function byHand(r) {
    var top = el("div", "pn-top"); top.appendChild(el("h2", null, "Run one by hand")); r.appendChild(top);
    var box = el("div", "roles"), t = el("textarea", "fd"), c = el("input", "fd"), go = btn("Run it", "bt go", send), out = el("div"), lb = el("label", "lb", "What should it do?"); box.setAttribute("role", "radiogroup"); box.setAttribute("aria-label", "Agent"); r.appendChild(box);
    t.id = "run-task"; lb.htmlFor = "run-task"; t.placeholder = "Say what to make, who it’s for and what it should lead to."; t.value = run.task; t.addEventListener("input", function () { run.task = t.value; }); r.appendChild(lb); r.appendChild(t);
    var m = el("details", "more"), cl = el("label", "lb", "Client ID"); m.appendChild(el("summary", null, "Keep it to one client")); m.appendChild(el("p", null, "It reads only that client’s memory. Leave it empty for the list of clients only.")); c.id = "run-client"; cl.htmlFor = "run-client"; c.value = run.client; c.addEventListener("input", function () { run.client = c.value; }); m.appendChild(cl); m.appendChild(c); m.open = !!run.client; r.appendChild(m);
    go.style.marginTop = "6px"; go.disabled = run.busy; r.appendChild(go); out.setAttribute("role", "status"); r.appendChild(out); if (run.out) result(run.out);
    var o = el("details", "more"), ls = el("p", "lks"); o.appendChild(el("summary", null, "Other agent desks and upkeep")); [["Hooks agents", "hooks-agents"], ["Diagnostic agents", "diagnostic-agents"], ["Performance agents", "performance-agents"], ["Studio kits", "studio-agents"]].forEach(function (x) { ls.appendChild(link(x[0], "/admin/" + x[1] + ".html")); }); o.appendChild(ls);
    o.appendChild(el("p", null, "Client documents added straight to the database need reading in before agents can use them.")); var bo = el("p"), bf = btn("Read in new documents", "bt", function () { bf.disabled = true; bo.textContent = "Reading them in…"; fetch("/api/rag/backfill", { method: "POST", credentials: "same-origin" }).then(function (x) { return x.json().then(function (d) { bf.disabled = false; var e = (d.results || []).filter(function (y) { return y.error; }).length; bo.textContent = x.ok ? many(d.processed || 0, "document", "documents") + " read in." + (e ? " " + many(e, "one", "of them") + " failed." : "") : "That didn’t work. Try again."; }); }).catch(function () { bf.disabled = false; bo.textContent = "That didn’t work. Try again."; }); }); o.appendChild(bf); o.appendChild(bo); r.appendChild(o);

    function roles() { box.textContent = ""; run.roles.forEach(function (x, i) { var l = el("label", "role"), n = el("input"); n.type = "radio"; n.name = "role"; n.value = x.id; n.checked = run.role ? run.role === x.id : !i; if (n.checked) run.role = x.id; n.addEventListener("change", function () { run.role = x.id; }); l.appendChild(n); l.appendChild(el("b", null, x.label)); l.appendChild(el("span", null, x.tagline || "")); box.appendChild(l); }); }
    if (run.roles) roles(); else { box.appendChild(el("p", "note", "Loading…")); get("/api/agents/roles").then(function (x) { run.roles = x.data.roles || []; if (box.isConnected) { if (run.roles.length) roles(); else box.firstChild.textContent = "No agents came back from the server."; } }).catch(function () { box.firstChild.textContent = "Couldn’t load the agents. Reload to try again."; }); }

    function send() {
      if (run.busy) return; if (run.task.trim().length < 5) { out.textContent = ""; out.appendChild(el("p", "note fix", "Say what it should do first.")); t.focus(); return; }
      run.busy = true; run.out = null; go.disabled = true; var began = Date.now(); wait("Sending it over…");
      fetch("/api/agents/run", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role: run.role, task: run.task.trim(), client_id: run.client.trim() || null }) }).then(function (x) { return x.json().catch(function () { return {}; }).then(function (d) { if (!x.ok || !d.run_id) throw new Error(d.error || "HTTP " + x.status); return check(d.run_id); }); }).then(function (d) { run.busy = false; run.out = d; go.disabled = false; result(d); }, function (e) { run.busy = false; go.disabled = false; out.textContent = ""; out.appendChild(el("p", "note fix", "It stopped before it finished: " + e.message)); });
      function check(id) { return new Promise(function (ok, no) { (function again(miss) { setTimeout(function () { get("/api/agents/runs/" + id).then(function (x) { var d = x.data; if (d.status === "completed") return ok(d); if (d.status === "failed") return no(new Error(d.error || "the run failed")); if (x.status !== 200 && miss > 4) return no(new Error("the server stopped answering")); wait("Working, " + Math.round((Date.now() - began) / 1000) + " seconds so far. Most take 30 to 120."); again(x.status === 200 ? 0 : miss + 1); }, function () { if (miss > 4) no(new Error("the connection dropped")); else again(miss + 1); }); }, 2000); })(0); }); }
    }
    function wait(x) { out.textContent = ""; var p = el("p", "note", x); p.style.marginTop = "14px"; out.appendChild(p); }
    function result(d) {
      out.textContent = ""; out.appendChild(el("div", "runout", d.output || "It finished without writing anything."));
      var calls = (Array.isArray(d.trace) ? d.trace : []).filter(function (x) { return x.type === "tool_use"; }), secs = Math.round((new Date(d.completed_at) - new Date(d.created_at)) / 1000), ev = { passed: "Passed its check", passed_after_retry: "Passed its check on another try", failed_after_retries: "Didn’t pass its check, so read it closely" }[d.eval_status];
      out.appendChild(el("p", null, [ev, d.eval_biggest_miss ? "Weakest part: " + d.eval_biggest_miss : "", secs > 0 ? secs + " seconds, " + many(calls.length, "lookup", "lookups") : ""].filter(Boolean).join(". ") + "."));
      out.appendChild(btn("Copy it", "bt", function () { navigator.clipboard.writeText(d.output || "").then(function () { Slate.toast("Copied."); }, function () { Slate.toast("Couldn’t copy. Select it and copy by hand.", null, true); }); })).style.marginTop = "12px";
    }
  }

  // ── Find anything ─────────────────────────────────────────────────────
  var pal = $("pal"), inp = $("pal-in"), ul = $("pal-list"), hits = [], at = 0;
  function everything() {
    var go = function (h) { return function () { if (location.hash === h) route(); else location.hash = h; }; }, l = [["Now", "Page", go("#now")], ["Contact sheet", "Today’s picks, all at once", function () { Slate.sheet(); go("#now")(); }], ["Rate the pieces", toRate() + " today", go("#rate")], ["Posting", "Page", go("#posting")], ["Mark consent", many(Slate.count("consent"), "clip not marked", "clips not marked"), go("#consent")], ["How many a day, and posting times", "Settings", go("#settings")], ["Held back", "Page", go("#held")], ["Rooms", "Page", go("#rooms")], ["Agents", "Page", go("#agents")], ["Run an agent by hand", "Agents", go("#agents")]];
    H.rooms.forEach(function (r) { l.push([r.name + " room", waits(r) || "Clear", function () { location.href = roomLink(r); }]); });
    Slate.lanes().forEach(function (x) { l.push(["Rate " + x.name, x.waiting + " waiting", function () { location.href = "/admin/agents.html?lane=" + encodeURIComponent(x.name) + "#rate"; }]); });
    H.agents.filter(function (a) { return a.kind === "scheduled"; }).forEach(function (a) { l.push([a.name, a.label, go("#agents/" + a.id)]); });
    Slate.waiting().forEach(function (p) { l.push([p.title, p.lane, function () { Slate.find(p.id); if (location.hash === "#rate") route(); else location.hash = "#rate"; }]); });
    return l;
  }
  function palette() { if (!H || pal.open) return; inp.value = ""; pal.showModal(); look(); }
  function look() {
    var q = inp.value.trim().toLowerCase().split(/\s+/).filter(Boolean); at = 0; ul.textContent = "";
    hits = everything().map(function (x, i) { var n = x[0].toLowerCase(), all = n + " " + x[1].toLowerCase(); return q.every(function (w) { return all.indexOf(w) >= 0; }) ? { x: x, s: (q.length && n.indexOf(q[0]) === 0 ? 0 : 1) * 1000 + i } : null; }).filter(Boolean).sort(function (a, b) { return a.s - b.s; }).slice(0, 40).map(function (h) { return h.x; });
    hits.forEach(function (x, i) { var li = el("li"); li.id = "pal-" + i; li.setAttribute("role", "option"); li.appendChild(el("span", null, x[0])); li.appendChild(el("em", null, x[1])); li.addEventListener("click", function () { pick(i); }); li.addEventListener("mousemove", function () { if (at !== i) { at = i; sel(); } }); ul.appendChild(li); });
    if (!hits.length) ul.appendChild(el("li", "none", "Nothing by that name.")); sel();
  }
  function sel() { [].forEach.call(ul.children, function (li, i) { li.setAttribute("aria-selected", i === at); }); if (hits.length) { inp.setAttribute("aria-activedescendant", "pal-" + at); ul.children[at].scrollIntoView({ block: "nearest" }); } else inp.removeAttribute("aria-activedescendant"); }
  function pick(i) { var h = hits[i]; if (!h) return; pal.close(); h[2](); }
  inp.addEventListener("input", look);
  inp.addEventListener("keydown", function (e) { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (hits.length) { at = (at + (e.key === "ArrowDown" ? 1 : hits.length - 1)) % hits.length; sel(); } } else if (e.key === "Enter") { e.preventDefault(); pick(at); } });
  pal.addEventListener("click", function (e) { if (e.target === pal) pal.close(); });
  document.addEventListener("keydown", function (e) { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); palette(); } });
  var wide = 0; window.addEventListener("resize", function () { clearTimeout(wide); wide = setTimeout(function () { if (H && V === "now") line(); }, 200); });

  start();
})();
