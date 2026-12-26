// The Slate: the day's social pieces for every lane, one at a time, with the
// same three answers a film gets in a room: Yes, Change it, No. Everything
// comes from /api/slate (routes/studio-slate.js), which answers only Kyron.
// Nothing here posts anything: a yes is what the publisher waits for.
//
// It is a part of the Studio page (agents.html). studio.js puts it on screen:
//   Slate.load()             read the pieces; gives back { status, data }
//   Slate.show(host, view)   the whole slate: rate, posting, held, consent, settings
//   Slate.part(host, more)   Kyron's part of the day: today's picks one at a
//                            time or on one contact sheet, one folder of
//                            footage, then what is left; more() names the rest
//   Slate.line()             the ten steps from footage to a post
//   Slate.count(view)        how many wait there
//   Slate.onChange(fn)       called after every answer, and with "line" once the line has moved
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var root = null, only = false, changed = function () {}, moved = function () {}, D = null, V = "rate", lane = "", open = null, words = {}, clips = null, picked = {}, passed = {}, cf = "unknown", cq = "", toastT = 0, busy = false,
    more = function () { return []; }, sheet = false, ticks = {}, spot = "", later = "";
  try { later = localStorage.getItem("toj-folder-later") || ""; } catch (e) { later = ""; }
  var MSG = {
    not_authenticated: "Sign in first.", owner_only: "The slate is Kyron’s.", slate_not_set_up: "The slate needs its database update first.", too_late: "That one has moved on. Reload to see where it is.",
    say_what_to_change: "Say what to change first.", has_fix_note: "This one has a fix note. Read it first.", changed_meanwhile: "That one just changed. Reload and look again.", yes_first: "Say yes to it first.",
    invalid_link: "Use a link that starts with https://.", invalid_quota: "Use whole numbers from 0 to 30.", invalid_dial: "Use 1 to 12 a day, 7 to 60 days, and 0 to 30 waiting.", pick_pieces: "Tick a piece first.", invalid_times: "Use times between 06:00 and 23:00, like 11:30.", invalid_posting: "Check the posting settings.", pick_clips: "Pick some clips first."
  };
  function el(t, c, x) { var n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = String(x); return n; }
  function btn(x, c, fn) { var b = el("button", c, x); b.type = "button"; b.addEventListener("click", fn); return b; }
  function api(m, p, body) {
    return fetch("/api/slate" + p, { method: m, credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { status: r.status, data: d }; }); });
  }
  function why(r) { var c = r && r.data && r.data.error; return MSG[c] || "That didn’t go through. Try again."; }
  function toast(x, undo, bad) {
    var t = $("st-toast"); clearTimeout(toastT); t.textContent = ""; t.className = "st-toast" + (bad ? " bad" : ""); t.appendChild(el("span", null, x));
    if (undo) t.appendChild(btn("Undo", null, function () { t.hidden = true; undo(); }));
    t.hidden = false; toastT = setTimeout(function () { t.hidden = true; }, undo ? 9000 : 5000);
  }
  function dayName(s, long) { return new Date(s + "T12:00:00").toLocaleDateString("en-US", long ? { weekday: "long", month: "long", day: "numeric" } : { month: "short", day: "numeric" }); }
  function time(s) { return new Date(s).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); }
  function many(n, one, more) { return n + " " + (n === 1 ? one : more); }
  function cover(p) { return p.media[0] && p.media[0].t === "image" ? p.media[0].url : null; }
  function full(p) { return (p.caption || "") + (p.hashtags.length ? "\n\n" + p.hashtags.join(" ") : ""); }
  function copy(p) { var done = function () { toast("Caption copied."); }; try { navigator.clipboard.writeText(full(p)).then(done, function () { toast("Couldn’t copy. Select it and copy by hand.", null, true); }); } catch (e) { toast("Couldn’t copy. Select it and copy by hand.", null, true); } }
  function of(list) { return D.pieces.filter(function (p) { return list.indexOf(p.status) >= 0; }); }
  // A clip keeps its file's own id: Google Drive's are long and start with 1.
  function onDrive(id) { return /^(drive-|1[\w-]{24,}$)/.test(id); }
  function filmed(p) { return !!(p.media[0] && p.media[0].t === "video"); }
  // Today's picks in the order they were picked, then the pool, best first.
  // What was set aside stays out until he asks for it.
  function place(p) { return D.today.picks.findIndex(function (x) { return x.id === p.id; }); }
  function aside(p) { return D.today.aside[p.id] || ""; }
  function picks() { return D.today.picks.map(function (x) { return D.pieces.find(function (p) { return p.id === x.id; }); }).filter(Boolean); }
  function left() { return picks().filter(function (p) { return p.status === "review"; }); }
  function pool() { return of(["review"]).filter(function (p) { return !aside(p); }); }
  function queue() {
    if (only) return left();
    if (lane === "aside") return of(["review"]).filter(aside).sort(function (a, b) { return a.day < b.day ? 1 : a.day > b.day ? -1 : (a.n || 0) - (b.n || 0); });
    return pool().filter(function (p) { return !lane || p.lane === lane; }).sort(function (a, b) {
      var x = place(a), y = place(b); if (x >= 0 || y >= 0) return (x < 0 ? 99 : x) - (y < 0 ? 99 : y);
      return (b.taste == null ? 50 : b.taste) - (a.taste == null ? 50 : a.taste) || filmed(b) - filmed(a) || (a.day < b.day ? 1 : a.day > b.day ? -1 : (a.n || 0) - (b.n || 0));
    });
  }
  function put(p) { D.pieces = D.pieces.map(function (x) { return x.id === p.id ? p : x; }); }
  // Where a yes leads, in words.
  function leads(p) {
    if (p.route.auto) return "A yes schedules this on " + p.route.to + " as " + p.route.name + ".";
    if (p.route.why === "video_only") return "A yes keeps this for you to post: the account for " + p.lane + " only takes video.";
    if (p.route.why === "needs_settings") return "A yes keeps this for you to post until you finish the posting settings.";
    return "A yes keeps this for you to post: no account is connected for " + p.lane + ".";
  }

  // The line moves with every answer.
  function again() { api("GET", "/line").then(function (r) { if (r.status === 200) { D.line = r.data.line; D.learned = r.data.learned; changed("line"); } }).catch(function () { /* the next load has it */ }); }
  function load() { return api("GET", "").then(function (r) { if (r.status === 200) D = r.data; return r; }); }

  // ── The page ──────────────────────────────────────────────────────────
  var VIEWS = [["rate", "To rate"], ["posting", "Posting"], ["held", "Held back"], ["consent", "Consent"], ["settings", "Settings"]];
  function count(v) { return v === "rate" ? left().length : v === "pool" ? of(["review"]).length : v === "posting" ? of(["approved", "scheduled", "pull_requested", "failed"]).length : v === "held" ? of(["blocked"]).length : v === "consent" ? D.clips.unknown : 0; }
  function draw() {
    if (!root || !D) return;
    changed();
    if (only) return part();
    var keep = root.querySelector(".rd-reel") ? root.querySelector(".rd-reel").scrollLeft : 0;
    root.textContent = "";
    var top = el("div", "st-top"), n = count("rate"), p = el("p");
    top.appendChild(el("h1", null, V === "rate" ? (n ? n + " to rate today" : "Today’s picks are rated") : VIEWS.find(function (v) { return v[0] === V; })[1]));
    if (V === "rate") {
      var w = count("pool"), o = Object.keys(D.today.aside).length;
      p.appendChild(document.createTextNode((w ? "The agents picked today’s out of everything waiting. " + (w - n ? many(w - n, "more piece is", "more pieces are") + " in the pool, best first" + (o ? ", and " + o + " of those are set aside. " : ". ") : "") : "Nothing is waiting. New pieces come in each morning. ") + "Your answers and notes steer tomorrow’s picks. "));
      if (D.films.length) { p.appendChild(document.createTextNode("Films wait in their rooms: ")); D.films.forEach(function (f, i) { if (i) p.appendChild(document.createTextNode(", ")); var a = el("a", null, f.name + " (" + f.waiting + ")"); a.href = "/admin/workspace.html?tab=review#" + encodeURIComponent(f.slug); p.appendChild(a); }); p.appendChild(document.createTextNode(".")); }
      top.appendChild(p);
    }
    root.appendChild(top);
    var tabs = el("div", "st-tabs"); tabs.setAttribute("role", "tablist"); tabs.setAttribute("aria-label", "Slate");
    VIEWS.forEach(function (v) {
      var b = btn(v[1], null, function () { V = v[0]; moved(V); draw(); }), c = count(v[0]); b.setAttribute("role", "tab"); b.setAttribute("aria-selected", V === v[0]); if (c) b.appendChild(el("b", null, c)); tabs.appendChild(b);
    });
    root.appendChild(tabs);
    ({ rate: rate, posting: posting, held: held, consent: consent, settings: settings })[V]();
    var reel = root.querySelector(".rd-reel"); if (reel) reel.scrollLeft = keep;
    var on = tabs.querySelector("[aria-selected=true]"); if (tabs.scrollWidth > tabs.clientWidth) tabs.scrollLeft = on.offsetLeft - 40;
  }

  // ── Your part ─────────────────────────────────────────────────────────
  // What only Kyron can do today: today's picks, then one folder of footage.
  // The strip on top is the whole of it; each frame fills in as he answers.
  function folders() { return D.clips.folders || 0; }
  function folderDone() { return !folders() || D.clips.marked_today > 0 || later === D.today.day; }
  function part() {
    root.textContent = ""; turn = say = null; var frame = root.closest(".now"); if (frame) frame.classList.toggle("sheet", sheet && spot !== "folder" && left().length > 1);
    var q = left(), all = picks(), top = el("div", "pn-top"), h = el("div", "yp-h"); root.appendChild(top); top.appendChild(h);
    var to = q.length + (folderDone() ? 0 : 1); h.appendChild(el("h2", null, "Your part today")); h.appendChild(el("p", null, to ? (to === 1 ? "One thing left" : to + " things left") : "Done"));
    if (q.length > 1) {
      var sg = el("div", "sg"); sg.setAttribute("role", "group"); sg.setAttribute("aria-label", "How to look");
      [[false, "One at a time"], [true, "Contact sheet"]].forEach(function (o) { var b = btn(o[1], null, function () { sheet = o[0]; spot = ""; part(); }); b.setAttribute("aria-pressed", sheet === o[0]); sg.appendChild(b); }); top.appendChild(sg);
    }
    if (all.length || folders()) root.appendChild(strip(all));
    var at = spot === "folder" && folders() ? "folder" : q.length ? "piece" : folderDone() && spot !== "folder" ? "end" : folders() ? "folder" : "end";
    if (at === "folder") return folder();
    if (at === "end") return end(all);
    if (sheet && q.length > 1) return contact(q);
    var now = q.find(function (p) { return p.id === open; }) || q[0]; open = now.id;
    [].forEach.call(root.querySelectorAll(".yp-f"), function (f) { f.setAttribute("aria-current", f.dataset.id === open); });
    root.appendChild(desk(now));
  }
  var WAS = { review: "", changes: "fix", rejected: "no" }, SAYS = { review: "waiting for your answer", changes: "sent back for a change", rejected: "you said no" };
  function strip(all) {
    var box = el("div", "yp"); box.setAttribute("role", "group"); box.setAttribute("aria-label", "Your part, piece by piece");
    all.forEach(function (p) {
      var was = p.status in WAS ? WAS[p.status] : "yes", b = btn(null, "yp-f " + was, function () { if (p.status !== "review") return answered(p); spot = ""; sheet = false; open = p.id; part(); }), pic = el("span", "pic"), v = p.media[0];
      b.dataset.id = p.id; b.title = p.title; b.setAttribute("aria-label", p.title + ", " + p.lane + ", " + (SAYS[p.status] || "you said yes"));
      if (v && v.t === "video" && v.url) { var m = el("video"); m.src = v.url + "#t=1"; m.preload = "metadata"; m.muted = true; m.playsInline = true; m.tabIndex = -1; pic.appendChild(m); } else if (cover(p)) { var i = el("img"); i.src = cover(p); i.alt = ""; pic.appendChild(i); }
      b.appendChild(pic); b.appendChild(el("span", "tag", { yes: "Yes", fix: "Change", no: "No" }[was] || p.lane)); box.appendChild(b);
    });
    if (folders()) {
      var done = folderDone(), f = btn(null, "yp-f yp-c" + (done ? D.clips.marked_today ? " yes" : " no" : ""), function () { spot = "folder"; part(); }), pc = el("span", "pic"); pc.appendChild(el("b", null, folders())); pc.appendChild(el("i", null, folders() === 1 ? "folder" : "folders")); f.appendChild(pc);
      f.appendChild(el("span", "tag", done ? (D.clips.marked_today ? "Marked" : "Tomorrow") : "Footage")); f.setAttribute("aria-label", "Consent, " + many(folders(), "folder", "folders") + " of footage not marked"); f.setAttribute("aria-current", spot === "folder" || (!left().length && !done)); box.appendChild(f);
    }
    return box;
  }
  function answered(p) { toast((SAYS[p.status] ? SAYS[p.status].charAt(0).toUpperCase() + SAYS[p.status].slice(1) : "You said yes") + ": " + p.title, ["approved", "changes", "rejected"].indexOf(p.status) >= 0 ? function () { answer(p, "undo", p.note || ""); } : null); }

  // Every pick at once: every slide of each one in view, a tick for each he
  // likes, and one yes for the ticked ones. Nothing is ticked for him.
  function contact(q) {
    var box = el("div", "cs"), go, all, foot = el("div", "cs-go"), msg = el("p"); root.appendChild(box);
    q.forEach(function (p) {
      var r = el("article", "cs-r"), info = el("div", "cs-i"), lb = el("label", "cs-t"), tick = el("input"), cap = el("p", "cap", p.caption || ""), film = el("div", "cs-s");
      tick.type = "checkbox"; tick.checked = !!ticks[p.id]; tick.addEventListener("change", function () { if (tick.checked) ticks[p.id] = 1; else delete ticks[p.id]; r.classList.toggle("on", tick.checked); tally(); }); r.classList.toggle("on", tick.checked);
      lb.appendChild(tick); lb.appendChild(el("span", null, p.title)); info.appendChild(lb); info.appendChild(el("p", "soft", p.lane)); info.appendChild(cap);
      if ((p.caption || "").length > 150) { cap.classList.add("cut"); var whole = btn("Read all of it", "lk", function () { cap.classList.remove("cut"); whole.remove(); }); info.appendChild(whole); }
      info.appendChild(el("p", "soft", leads(p))); var acts = el("div", "cs-a"), grow = function () { var on = r.classList.toggle("grown"); bigger.textContent = on ? "Make it smaller" : "See it bigger"; r.scrollIntoView({ block: "nearest" }); }, bigger = btn("See it bigger", "lk", grow); acts.appendChild(bigger); acts.appendChild(btn("Change it or say no", "lk", function () { sheet = false; open = p.id; part(); })); info.appendChild(acts);
      film.tabIndex = 0; film.setAttribute("role", "group"); film.setAttribute("aria-label", p.title + (p.media.length > 1 ? ", " + p.media.length + " slides" : ""));
      p.media.forEach(function (m, i) { var x = el(m.t === "video" ? "video" : "img"); if (m.t === "video") { x.controls = true; x.playsInline = true; x.preload = "metadata"; x.setAttribute("aria-label", p.title); } else { x.alt = p.title + (p.media.length > 1 ? ", slide " + (i + 1) : ""); x.loading = "lazy"; x.addEventListener("click", grow); } x.src = m.url || ""; film.appendChild(x); });
      r.appendChild(info); r.appendChild(film); box.appendChild(r);
    });
    all = btn("", "rd-small", function () { var on = q.every(function (p) { return ticks[p.id]; }); ticks = {}; if (!on) q.forEach(function (p) { ticks[p.id] = 1; }); [].forEach.call(box.querySelectorAll("input"), function (x, i) { x.checked = !!ticks[q[i].id]; box.children[i].classList.toggle("on", x.checked); }); tally(); });
    go = btn("", "rd-small yes", function () { together(q.filter(function (p) { return ticks[p.id]; }).map(function (p) { return p.id; }), "yes"); });
    msg.setAttribute("role", "status"); foot.appendChild(go); foot.appendChild(all); foot.appendChild(msg); root.appendChild(foot); tally();
    function tally() { var n = q.filter(function (p) { return ticks[p.id]; }).length; go.textContent = n ? "Yes to " + (n === q.length ? "all " + n : n) : "Yes"; go.disabled = !n; all.textContent = n === q.length ? "Clear the ticks" : "Tick all " + q.length; msg.textContent = n ? "Only what you ticked goes ahead." : "Tick the ones you like."; }
  }
  function together(ids, a) {
    if (busy || !ids.length) return; busy = true;
    api("POST", "/answers", { ids: ids, answer: a }).then(function (r) {
      busy = false; if (r.status !== 200) return toast(why(r), null, true);
      r.data.pieces.forEach(function (p) { put(p); delete ticks[p.id]; }); var n = r.data.pieces.length, miss = r.data.left.length; draw(); again();
      if (a === "undo") return toast(many(n, "piece is", "pieces are") + " waiting for you again.");
      toast((n ? "Yes to " + n + "." : "Nothing changed.") + (miss ? " " + many(miss, "one", "of them") + " moved on first, so look at " + (miss === 1 ? "it" : "them") + " again." : ""), n ? function () { together(r.data.pieces.map(function (p) { return p.id; }), "undo"); } : null, !n);
    }, function () { busy = false; toast("That didn’t go through. Check your connection and try again.", null, true); });
  }

  function folder() {
    var box = el("div", "yp-fold"); root.appendChild(box);
    if (!clips) { box.appendChild(el("p", "st-wait", "Opening the footage list…")); api("GET", "/clips").then(function (r) { if (r.status !== 200) return toast(why(r), null, true); clips = r.data; if (only) part(); }); return; }
    if (!nextFolder(box, function () { later = D.today.day; try { localStorage.setItem("toj-folder-later", later); } catch (e) { /* it stays put for this visit */ } spot = ""; part(); })) box.appendChild(el("p", "st-empty", "You’ve skipped every folder that’s left. They come back when you reload."));
  }

  function end(all) {
    var box = el("div", "yp-end"), said = all.filter(function (p) { return p.status !== "review"; }), yes = said.filter(function (p) { return !(p.status in WAS); }), self = yes.filter(function (p) { return p.route.auto; }).length, back = said.filter(function (p) { return p.status === "changes"; }).length, l = [], hand = yes.length - self;
    box.appendChild(el("p", "big", said.length ? "That’s your part for today." : "Nothing needs you right now."));
    if (self) l.push(many(self, "yes goes up by itself.", "yeses go up by themselves.")); if (hand) l.push(many(hand, "is yours to post.", "are yours to post.")); if (back) l.push(many(back, "goes back for a change.", "go back for a change."));
    box.appendChild(el("p", "say", (l.length ? l.join(" ") + " " : "") + "The agents carry on from here, and the next picks come in the morning."));
    var ul = el("div", "yp-more"), rest = count("pool"); (hand ? [{ text: "Post the ones that are yours", note: many(hand, "piece", "pieces"), href: "#posting" }] : []).concat(more()).concat(rest ? [{ text: "Rate more from the pool", note: rest + " waiting", href: "#rate" }] : []).forEach(function (x) { var a = el("a", "wt"), h = el("div", "h"); a.href = x.href; h.appendChild(el("span", null, x.text)); h.appendChild(el("b", null, x.note)); a.appendChild(h); ul.appendChild(a); });
    if (ul.children.length) { box.appendChild(el("h3", null, "If you have more time")); box.appendChild(ul); } root.appendChild(box);
  }

  // ── To rate ───────────────────────────────────────────────────────────
  function rate() {
    var row = el("div", "st-lanes"), all = pool(), off = of(["review"]).filter(aside); row.setAttribute("role", "group"); row.setAttribute("aria-label", "Lane");
    [""].concat(D.lanes, off.length ? ["aside"] : []).forEach(function (l) {
      var c = l === "aside" ? off.length : l ? all.filter(function (p) { return p.lane === l; }).length : all.length, b = btn(l === "aside" ? "Set aside" : l || "Every lane", null, function () { lane = l; open = null; draw(); });
      b.setAttribute("aria-pressed", lane === l); if (c) b.appendChild(el("b", null, c)); row.appendChild(b);
    });
    root.appendChild(row);
    var q = queue();
    if (!q.length) { root.appendChild(el("p", "st-empty", all.length ? "Nothing waiting here." : "You’re caught up.")); return; }
    var now = q.find(function (p) { return p.id === open; }) || q[0]; open = now.id;
    var reel = el("div", "rd-reel"), last = ""; reel.setAttribute("role", "group"); reel.setAttribute("aria-label", "Pieces waiting, today’s picks first");
    q.forEach(function (p) {
      var b = btn(null, "is-you" + (p.check !== "pass" ? " fixes" : ""), function () { open = p.id; q.forEach(function (x, i) { reel.children[i].setAttribute("aria-current", x.id === p.id); }); spot.textContent = ""; spot.appendChild(desk(p)); });
      b.setAttribute("aria-current", p.id === now.id); b.setAttribute("aria-label", p.title + ", " + p.lane + ", " + dayName(p.day)); b.title = p.title;
      var mark = lane === "aside" ? dayName(p.day) : place(p) >= 0 ? "Today" : "The pool"; b.appendChild(el("span", "d", mark !== last ? mark : "")); last = mark;
      var pic = el("span", "pic"); if (cover(p)) { var i = el("img"); i.loading = "lazy"; i.alt = ""; i.src = cover(p); pic.appendChild(i); } else pic.appendChild(el("span", "v", p.media[0] && p.media[0].t === "video" ? "Video" : "No picture yet")); b.appendChild(pic); b.appendChild(el("span", "bar")); reel.appendChild(b);
    });
    root.appendChild(reel);
    var spot = el("div"); root.appendChild(spot); spot.appendChild(desk(now));
    requestAnimationFrame(function () { var c = reel.querySelector("[aria-current=true]"); if (c && (c.offsetLeft < reel.scrollLeft || c.offsetLeft + 90 > reel.scrollLeft + reel.clientWidth)) reel.scrollLeft = c.offsetLeft - 8; });
  }

  function arrow(d) { var s = document.createElementNS("http://www.w3.org/2000/svg", "svg"), p = document.createElementNS("http://www.w3.org/2000/svg", "path"); s.setAttribute("viewBox", "0 0 20 20"); s.setAttribute("aria-hidden", "true"); p.setAttribute("d", d); s.appendChild(p); return s; }
  var turn = null, say = null; // the piece on the desk: change its slide, answer it
  function desk(p) {
    var box = el("article", "rd-desk" + (p.aspect === "16:9" ? " wide" : "")), at = 0, n = p.media.length, sure = false;
    var film = el("div", "rd-film"), show = el("div", "st-show"), big = null, prev, next, strip = null; box.appendChild(film); film.appendChild(show);
    if (n && p.media[0].t === "video" && p.media[0].url) { big = el("video"); big.controls = true; big.playsInline = true; big.setAttribute("playsinline", ""); big.preload = "metadata"; big.src = p.media[0].url; big.setAttribute("aria-label", p.title); show.appendChild(big); }
    else if (n && p.media[0].url) {
      big = el("img"); big.src = p.media[0].url; show.appendChild(big);
      if (n > 1) {
        prev = btn(null, "st-turn prev", function () { go(at - 1); }); prev.appendChild(arrow("M13 3L6 10l7 7")); prev.setAttribute("aria-label", "Slide before");
        next = btn(null, "st-turn next", function () { go(at + 1); }); next.appendChild(arrow("M7 3l7 7-7 7")); next.setAttribute("aria-label", "Next slide"); show.appendChild(prev); show.appendChild(next);
        var x0 = null; show.addEventListener("touchstart", function (e) { x0 = e.touches[0].clientX; }, { passive: true }); show.addEventListener("touchend", function (e) { var dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 40) go(at + (dx < 0 ? 1 : -1)); }, { passive: true });
      }
    } else show.appendChild(el("div", "none", "Its picture hasn’t arrived yet. It comes with the next run."));
    function go(i) {
      if (n < 2 || i < 0 || i >= n) return; at = i; big.src = p.media[i].url; label();
      if (strip) { var b = strip.children[i]; if (b.offsetLeft < strip.scrollLeft || b.offsetLeft + b.offsetWidth > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = b.offsetLeft - 20; }
    }
    function label() { if (!big || big.tagName !== "IMG") return; big.alt = p.title + (n > 1 ? ", slide " + (at + 1) + " of " + n : ""); if (prev) { prev.disabled = !at; next.disabled = at === n - 1; } if (strip) [].forEach.call(strip.children, function (b, i) { b.setAttribute("aria-current", i === at); }); }

    var main = el("div", "rd-main"), head = el("div"); box.appendChild(main);
    head.appendChild(el("h1", null, p.title)); if (p.caption) { var c = el("p", "cap", p.caption); c.style.marginTop = "10px"; head.appendChild(c); } if (p.hashtags.length) head.appendChild(el("p", "tags", p.hashtags.join(" "))); main.appendChild(head);
    var pk = D.today.picks[place(p)]; if (pk && pk.why.length) { var y = el("p", "st-why"); y.appendChild(el("b", null, "Why it was picked")); y.appendChild(document.createTextNode(pk.why.map(function (x) { return /[.!?]$/.test(x) ? x : x + "."; }).join(" "))); main.appendChild(y); }
    if (p.check !== "pass") { var f = el("div", "st-fix"); f.appendChild(el("b", null, "Needs a fix first")); f.appendChild(document.createTextNode(p.check_notes || "The check stopped on this one.")); main.appendChild(f); }
    var keys = el("div", "rd-keys"), line = el("p", "rd-say", leads(p)), note = el("textarea"), yes; keys.setAttribute("role", "group"); keys.setAttribute("aria-label", "Your answer"); line.setAttribute("role", "status");
    function tell(x, tone) { line.textContent = x; line.className = "rd-say " + (tone || ""); }
    function send(a) {
      if (busy) return;
      if (a === "change" && !note.value.trim()) { tell("Say what to change, then press Change it again.", "fix"); note.focus(); return; }
      if (a === "yes" && p.check !== "pass" && !sure) { sure = true; yes.textContent = "Yes anyway"; tell("It has a fix note. Press again if it’s good as it is.", "fix"); return; }
      answer(p, a, note.value, sure);
    }
    keys.appendChild(yes = btn("Yes", "rd-key yes", function () { send("yes"); })); keys.appendChild(btn("Change it", "rd-key fix", function () { send("change"); })); keys.appendChild(btn("No", "rd-key no", function () { send("no"); }));
    main.appendChild(keys); main.appendChild(line);
    var nb = el("div", "rd-note"), w = el("div"), lb = el("label", null, "Your note"); note.id = "st-note"; lb.htmlFor = "st-note"; note.maxLength = 1000; note.placeholder = "What to change, or why"; note.value = words[p.id] || p.note || ""; note.addEventListener("input", function () { words[p.id] = note.value; });
    w.appendChild(lb); w.appendChild(note); nb.appendChild(w); nb.appendChild(btn("Copy caption", "rd-small", function () { copy(p); })); main.appendChild(nb);
    if (!only) main.appendChild(el("p", "st-keys", "On a keyboard: Y for yes, N for no, C to write a change, arrows to turn slides."));

    var facts = el("aside", "rd-facts"); facts.hidden = only; facts.setAttribute("aria-label", "About this piece"); facts.appendChild(el("h2", null, "About this piece")); box.appendChild(facts);
    function fact(b, x) { if (!b && !x) return; var d = el("div"); if (b) d.appendChild(el("b", null, b)); if (x) d.appendChild(el("p", null, x)); facts.appendChild(d); }
    fact(p.lane, dayName(p.day, true) + (p.n ? ", piece " + p.n : ""));
    fact(p.format ? p.format.charAt(0).toUpperCase() + p.format.slice(1) + (n > 1 ? ", " + n + " slides" : "") : null, p.platforms.length ? "Made for " + p.platforms.join(", ") : null);
    if (p.check === "pass") fact("Passed its check", p.check_notes);
    fact({ no_athletes: "No athletes in it", cleared: "Consent on file" }[p.consent] || "Consent not confirmed", null);
    if (aside(p)) fact("Set aside", aside(p)); else if (p.taste != null) fact("Creative read: " + p.taste + " of 100", p.taste_why);
    if (p.master) fact(null, "Master: " + p.master);

    if (only) head.insertBefore(el("p", "st-from", p.lane + ", " + dayName(p.day, true)), head.firstChild);
    if (n > 1 && !only) {
      var t = el("div", "rd-time"); strip = el("div", "st-strip"); strip.setAttribute("role", "group"); strip.setAttribute("aria-label", "Slides");
      p.media.forEach(function (m, i) { var b = btn(null, null, function () { go(i); }), im = el("img"); im.alt = ""; im.src = m.url || ""; im.loading = "lazy"; b.setAttribute("aria-label", "Slide " + (i + 1)); b.appendChild(im); strip.appendChild(b); }); t.appendChild(strip); box.appendChild(t);
    }
    label(); turn = function (d) { go(at + d); }; say = function (a) { if (a === "change") note.focus(); else send(a); };
    return box;
  }
  var SAID = { yes: "Yes", change: "Sent back for a change", no: "No" };
  function answer(p, a, note, sure) {
    busy = true;
    var q = queue(), i = q.findIndex(function (x) { return x.id === p.id; }), after = q[i + 1] || q[i - 1];
    api("POST", "/pieces/" + encodeURIComponent(p.id) + "/answer", { answer: a, note: note, sure: sure === true }).then(function (r) {
      busy = false; if (r.status !== 200) return toast(why(r), null, true);
      put(r.data.piece); delete words[p.id]; if (V === "rate" && a !== "undo") open = after ? after.id : null; if (a === "undo") { if (V !== "rate") moved("rate"); V = "rate"; lane = lane === p.lane ? lane : ""; open = p.id; spot = ""; }
      draw(); again(); if (SAID[a]) toast(SAID[a] + ": " + p.title, function () { answer(p, "undo", note); }); else toast({ undo: "It’s waiting for you again.", pull: "Being pulled. It won’t post.", keep: "It stays scheduled." }[a] || "Saved.");
      if (r.data.piece.status === "pull_requested" && a !== "pull") toast("The publisher already had this one, so it’s being pulled.");
    }, function () { busy = false; toast("That didn’t go through. Check your connection and try again.", null, true); });
  }
  document.addEventListener("keydown", function (e) {
    if (!root || !root.isConnected || V !== "rate" || !turn || document.querySelector("dialog[open]") || e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT|VIDEO)$/.test(e.target.tagName) || !root.querySelector(".rd-desk")) return;
    var k = e.key.toLowerCase();
    if (k === "arrowright" || k === "arrowleft") { e.preventDefault(); turn(k === "arrowright" ? 1 : -1); } else if (!e.repeat && (k === "y" || k === "n" || k === "c")) { e.preventDefault(); say({ y: "yes", n: "no", c: "change" }[k]); }
  });

  // ── Posting ───────────────────────────────────────────────────────────
  function rowOf(p, lines, acts, bare) {
    var r = el("article", "st-row" + (bare ? " bare" : "")), b = el("div");
    if (!bare) { if (cover(p)) { var i = el("img"); i.src = cover(p); i.alt = ""; i.loading = "lazy"; r.appendChild(i); } else r.appendChild(el("span", "blank")); }
    b.appendChild(el("h3", null, p.title)); lines.forEach(function (x) { if (x) b.appendChild(typeof x === "string" ? el("p", null, x) : x); }); r.appendChild(b);
    var a = el("div", "acts"); (acts || []).forEach(function (x) { if (x) a.appendChild(x); }); r.appendChild(a); return r;
  }
  function soft(x, c) { return el("p", c || "soft", x); }
  function section(host, title, line, list, fn) { if (!list.length) return; var s = el("section"); s.appendChild(el("h2", null, title + " (" + list.length + ")")); if (line) s.appendChild(el("p", null, line)); list.forEach(function (p) { s.appendChild(fn(p)); }); host.appendChild(s); }
  function files(p) { var f = el("p", "files"); p.media.forEach(function (m, i) { if (!m.url) return; var a = el("a", null, p.media.length > 1 ? "Slide " + (i + 1) : m.t === "video" ? "Open the video" : "Open the picture"); a.href = m.url; a.target = "_blank"; a.rel = "noopener"; f.appendChild(a); }); return f; }
  function posting() {
    var host = el("div", "st-list"), yes = of(["approved"]), ask = function (p, a) { return function () { answer(p, a, p.note || ""); }; };
    var undo = function (p) { return btn("Take back my yes", "rd-small no", ask(p, "undo")); };
    var mine = function (p) {
      var post = btn("Mark it posted", "rd-small yes", function () { api("POST", "/pieces/" + encodeURIComponent(p.id) + "/posted", {}).then(function (r) { if (r.status !== 200) return toast(why(r), null, true); put(r.data.piece); draw(); again(); toast("Marked posted."); }); });
      return rowOf(p, [soft(p.lane), p.caption, files(p)], [btn("Copy caption", "rd-small", function () { copy(p); }), post, undo(p)]);
    };
    section(host, "Didn’t post", null, of(["failed"]), function (p) { return rowOf(p, [soft(p.lane), soft(p.schedule_note || "The publisher didn’t say why.", "fix")], [btn("Try again", "rd-small yes", ask(p, "yes")), btn("Copy caption", "rd-small", function () { copy(p); })]); });
    section(host, "Post these yourself", "No connected account takes these. Copy the caption, open the pictures, then mark it posted.", yes.filter(function (p) { return !p.route.auto; }), mine);
    section(host, "Going up", "The publisher schedules each yes at its next run and shows the time here.", yes.filter(function (p) { return p.route.auto; }).concat(of(["scheduled", "pull_requested"])), function (p) {
      var st = p.status === "scheduled" ? "Posts " + (p.publish_at ? time(p.publish_at) : "soon") + (p.accounts.length ? " on " + p.accounts.join(", ") : "") : p.status === "pull_requested" ? "Being pulled at the next run." : "Yes. Goes to " + p.route.to + " as " + p.route.name + ".";
      return rowOf(p, [soft(p.lane), st], [p.status === "scheduled" ? btn("Pull it", "rd-small no", ask(p, "pull")) : p.status === "pull_requested" ? (p.publish_at ? btn("Keep it scheduled", "rd-small", ask(p, "keep")) : null) : undo(p)]);
    });
    section(host, "Change asked for", "The next run remakes these from your note.", of(["changes"]), function (p) { return rowOf(p, [soft(p.lane), p.note], [btn("Take it back", "rd-small no", ask(p, "undo"))]); });
    section(host, "Posted", "The last 30 days.", of(["posted"]), function (p) { var l = el("p", "files"); p.posts.forEach(function (x) { var a = el("a", null, x.platform); a.href = x.url; a.target = "_blank"; a.rel = "noopener"; l.appendChild(a); }); return rowOf(p, [soft(p.lane + (p.posted_at ? ", " + time(p.posted_at) : "")), l], []); });
    section(host, "No", "The last 30 days.", of(["rejected", "pulled"]), function (p) { return rowOf(p, [soft(p.lane + (p.status === "pulled" ? ", pulled" : "")), p.note], [btn("Rate it again", "rd-small no", ask(p, "undo"))]); });
    if (!host.childNodes.length) host.appendChild(el("p", "st-empty", "Nothing here yet. Say yes to a piece and it shows up here, with where it’s going."));
    root.appendChild(host);
  }

  // ── Held back ─────────────────────────────────────────────────────────
  function held() {
    var host = el("div", "st-list"), by = {}; of(["blocked"]).forEach(function (p) { (by[p.block] = by[p.block] || []).push(p); });
    Object.keys(by).sort(function (a, b) { return by[b].length - by[a].length; }).forEach(function (k) {
      section(host, k, null, by[k].sort(function (a, b) { return a.day < b.day ? 1 : -1; }), function (p) { return rowOf(p, [soft(p.lane + ", " + dayName(p.day))], [], true); });
      if (/consent/i.test(k)) { var pp = el("p"); pp.appendChild(btn("Open Consent", "rd-small", function () { V = "consent"; moved(V); draw(); })); host.lastChild.insertBefore(pp, host.lastChild.children[1]); }
    });
    if (!host.childNodes.length) host.appendChild(el("p", "st-empty", "Nothing is held back."));
    root.appendChild(host);
  }

  // ── Consent ───────────────────────────────────────────────────────────
  function markClips(ids, v) {
    if (busy) return; busy = true; var on = {}; ids.forEach(function (i) { on[i] = 1; });
    api("POST", "/clips/consent", { ids: ids, consent: v }).then(function (r) {
      busy = false; if (r.status !== 200) return toast(why(r), null, true);
      clips.clips.forEach(function (c) { if (on[c.id]) c.consent = v; }); picked = {}; spot = "";
      var not = clips.clips.filter(function (c) { return c.consent === "unknown"; }), f = {}; not.forEach(function (c) { f[c.folder || ""] = 1; }); D.clips.unknown = not.length; D.clips.folders = Object.keys(f).length; if (v !== "unknown") D.clips.marked_today = (D.clips.marked_today || 0) + r.data.marked;
      draw(); again(); toast(many(r.data.marked, "clip", "clips") + " marked: " + clips.words[v] + ".");
    }, function () { busy = false; toast("That didn’t go through. Try again.", null, true); });
  }
  // One folder at a time: the one with the most clips waiting. A mark covers
  // young athletes, so it takes a second press that says what it means.
  function nextFolder(host, notToday) {
    var by = {}; clips.clips.forEach(function (c) { if (c.consent !== "unknown") return; var f = c.folder || "No folder"; (by[f] = by[f] || []).push(c); });
    var names = Object.keys(by).filter(function (f) { return !passed[f]; }).sort(function (a, b) { return by[b].length - by[a].length || a.localeCompare(b); }), here = {}, far = 0;
    // Cleared clips still only in Google Drive: a copy in Dropbox carries the same name and mark.
    clips.clips.forEach(function (c) { if (c.consent === "cleared" || c.consent === "no_athletes") { if (onDrive(c.id)) far++; else here[c.name] = 1; } });
    clips.clips.forEach(function (c) { if (onDrive(c.id) && here[c.name] && (c.consent === "cleared" || c.consent === "no_athletes")) far--; });
    if (far && !notToday) host.appendChild(el("p", "st-rule", many(far, "clip you cleared is", "clips you cleared are") + " only in Google Drive, where the morning runs can’t open them. Copy them into Dropbox, TOJ Engine, Footage Drop, and your marks carry over."));
    if (!names.length) return false;
    var f = names[0], list = by[f], box = el("section", "st-nextf"), left = el("div"), days = list.map(function (c) { return c.shot_on; }).filter(Boolean).sort(), secs = list.reduce(function (t, c) { return t + (c.seconds || 0); }, 0), armed = "", say = el("p", "say"), keys = el("div", "keys");
    left.appendChild(el("p", "of", notToday ? "One folder a day, " + names.length + " to go" : "Next folder, " + names.length + " to go")); left.appendChild(el("h2", null, f));
    left.appendChild(el("p", null, [many(list.length, "clip", "clips"), list[0].lane, days.length ? (days[0] === days[days.length - 1] ? dayName(days[0]) : dayName(days[0]) + " to " + dayName(days[days.length - 1])) : "", list.every(function (c) { return c.seconds; }) ? Math.max(1, Math.round(secs / 60)) + " min in all" : ""].filter(Boolean).join(", ")));
    left.appendChild(el("small", null, list.slice(0, 4).map(function (c) { return c.name; }).join(", ") + (list.length > 4 ? " and " + (list.length - 4) + " more" : "")));
    say.setAttribute("role", "status"); say.textContent = "Only mark a folder when the same answer is true for every clip in it. " + (notToday ? "Otherwise open Consent and pick clips one by one." : "Otherwise pick clips below.");
    var MEANS = { cleared: "Press again to confirm: every athlete in all " + list.length + " has a signed release on file.", no_athletes: "Press again to confirm: no athlete appears in any of the " + list.length + ".", not_cleared: "Press again to confirm: none of these " + list.length + " can be used." };
    [["cleared", "Consent on file", "yes"], ["no_athletes", "No athletes", ""], ["not_cleared", "Not cleared", "no"]].forEach(function (o) {
      var b = btn(o[1], "rd-small " + o[2], function () {
        if (armed !== o[0]) { armed = o[0]; say.textContent = MEANS[o[0]]; [].forEach.call(keys.children, function (k) { k.classList.toggle("armed", k === b); }); return; }
        markClips(list.map(function (c) { return c.id; }), o[0]);
      }); keys.appendChild(b);
    });
    keys.appendChild(btn(notToday ? "Show another" : "Skip for now", "rd-small", function () { passed[f] = 1; draw(); })); if (notToday) keys.appendChild(btn("Not today", "rd-small", notToday));
    left.appendChild(keys); left.appendChild(say); box.appendChild(left); host.appendChild(box); return true;
  }
  function consent() {
    if (!clips) { root.appendChild(el("p", "st-wait", "Opening the footage list…")); api("GET", "/clips").then(function (r) { if (r.status !== 200) return toast(why(r), null, true); clips = r.data; if (V === "consent") draw(); }); return; }
    var p = el("p", "st-rule"); p.appendChild(document.createTextNode("Only you mark consent. ")); p.appendChild(el("b", null, "Consent on file")); p.appendChild(document.createTextNode(" means every athlete in the clip has a signed release on file. ")); p.appendChild(el("b", null, "No athletes")); p.appendChild(document.createTextNode(" means none appear. Agents cut only clips marked one of those two.")); root.appendChild(p);
    var bar = el("div", "st-tools"), sel = el("select"); sel.setAttribute("aria-label", "Show");
    [["unknown", "Not marked"], ["cleared", "Consent on file"], ["no_athletes", "No athletes"], ["not_cleared", "Not cleared"], ["", "All clips"]].forEach(function (o) { var x = el("option", null, o[1] + " (" + clips.clips.filter(function (c) { return !o[0] || c.consent === o[0]; }).length + ")"); x.value = o[0]; x.selected = cf === o[0]; sel.appendChild(x); });
    sel.addEventListener("change", function () { cf = sel.value; picked = {}; draw(); });
    var find = el("input"), num = el("span"); find.type = "search"; find.placeholder = "File or folder"; find.value = cq; find.setAttribute("aria-label", "Find a clip"); find.addEventListener("input", function () { cq = find.value; body(); });
    function tally() { var n = Object.keys(picked).length; num.textContent = n ? many(n, "clip picked", "clips picked") : "None picked"; }
    function mark(v) { return function () { var ids = Object.keys(picked); if (!ids.length) return toast("Pick some clips first.", null, true); markClips(ids, v); }; }
    bar.appendChild(sel); bar.appendChild(find); bar.appendChild(num); num.setAttribute("role", "status"); bar.appendChild(btn("Consent on file", "rd-small yes", mark("cleared"))); bar.appendChild(btn("No athletes", "rd-small", mark("no_athletes"))); bar.appendChild(btn("Not cleared", "rd-small no", mark("not_cleared"))); if (cf !== "unknown") bar.appendChild(btn("Unmark", "rd-small no", mark("unknown")));
    if (cf === "unknown" && !cq) nextFolder(root);
    root.appendChild(bar); var host = el("div"); root.appendChild(host); tally(); body();
    function body() {
      host.textContent = ""; var q = cq.trim().toLowerCase(), by = {};
      clips.clips.forEach(function (c) { if ((cf && c.consent !== cf) || (q && (c.name + " " + (c.folder || "")).toLowerCase().indexOf(q) < 0)) return; var f = c.folder || "No folder"; (by[f] = by[f] || []).push(c); });
      var names = Object.keys(by).sort(); if (!names.length) host.appendChild(el("p", "st-empty", "No clips here."));
      names.forEach(function (f) {
        var d = el("details", "st-fold"), s = el("summary"), all = el("input"), list = by[f]; d.open = !!q || names.length < 4; all.type = "checkbox"; all.setAttribute("aria-label", "Pick all in " + f); all.checked = list.every(function (c) { return picked[c.id]; });
        all.addEventListener("click", function (e) { e.stopPropagation(); list.forEach(function (c) { if (all.checked) picked[c.id] = 1; else delete picked[c.id]; }); [].forEach.call(d.querySelectorAll(".st-clip input"), function (x) { x.checked = all.checked; }); tally(); });
        s.appendChild(all); s.appendChild(document.createTextNode(f + " ")); s.appendChild(el("i", null, many(list.length, "clip", "clips") + (list[0].lane ? ", " + list[0].lane : ""))); d.appendChild(s);
        list.sort(function (a, b) { return String(b.shot_on).localeCompare(String(a.shot_on)) || a.name.localeCompare(b.name); }).forEach(function (c) {
          var r = el("label", "st-clip"), x = el("input"), t = el("span", null, c.name + " "); x.type = "checkbox"; x.checked = !!picked[c.id]; x.addEventListener("change", function () { if (x.checked) picked[c.id] = 1; else delete picked[c.id]; all.checked = list.every(function (y) { return picked[y.id]; }); tally(); });
          t.appendChild(el("small", null, [c.shot_on ? dayName(c.shot_on) : "", c.seconds ? Math.round(c.seconds) + " s" : ""].filter(Boolean).join(", "))); r.appendChild(x); r.appendChild(t); r.appendChild(el("em", { cleared: "ok", no_athletes: "ok", not_cleared: "off" }[c.consent] || "", clips.words[c.consent])); d.appendChild(r);
        });
        host.appendChild(d);
      });
    }
  }

  // ── Settings ──────────────────────────────────────────────────────────
  function settings() {
    var host = el("div", "st-form"), q = (D.quota && D.quota.lanes) || {}, po = D.posting || {}, tk = po.tiktok || {}; root.appendChild(host);
    function line(name, small, input) { var l = el("label", "st-line"), t = el("span", null, name); if (small) t.appendChild(el("small", null, small)); l.appendChild(t); l.appendChild(input); return l; }
    function pick(opts, val, label) { var s = el("select"); opts.forEach(function (o) { var x = el("option", null, o[1]); x.value = o[0]; x.selected = o[0] === (val || ""); s.appendChild(x); }); if (label) s.setAttribute("aria-label", label); return s; }
    function save(sec, label, fn) { var g = el("div", "go"), m = el("span"); m.setAttribute("role", "status"); g.appendChild(btn(label, "rd-small yes", function () { m.textContent = "Saving…"; fn().then(function (r) { m.textContent = r.status === 200 ? "Saved. The next run uses it." : why(r); if (r.status === 200) Object.assign(D, r.data); }, function () { m.textContent = "That didn’t go through. Try again."; }); })); g.appendChild(m); sec.appendChild(g); }
    var a = el("section"), sum = el("b"), nums = {}; a.appendChild(el("h2", null, "How many a day")); var ap = el("p"); ap.appendChild(document.createTextNode("The morning runs make this many for each lane. ")); ap.appendChild(sum); a.appendChild(ap);
    function total() { var n = D.lanes.reduce(function (t, l) { return t + (Number(nums[l].value) || 0); }, 0); sum.textContent = many(n, "piece", "pieces") + " a day."; }
    D.lanes.forEach(function (l) { var i = el("input"); i.type = "number"; i.min = 0; i.max = 30; i.value = q[l] || 0; i.addEventListener("input", total); nums[l] = i; a.appendChild(line(l, null, i)); }); total();
    save(a, "Save how many", function () { var b = {}; D.lanes.forEach(function (l) { b[l] = Number(nums[l].value); }); return api("PUT", "/quota", b); }); host.appendChild(a);

    var y = el("section"), Q = D.today.dials, dial = {}; y.appendChild(el("h2", null, "How much comes to you")); y.appendChild(el("p", null, "The agents pick the day’s best for you. The rest wait in the pool, and nothing is deleted."));
    [["picks", "Pieces to rate a day", null, 1, 12], ["keep_days", "Set a piece aside after", "Days it has waited", 7, 60], ["slides_full", "Pause new slides for a lane at", "Pieces already waiting there. Cuts of real footage never pause.", 0, 30]].forEach(function (o) { var i = el("input"); i.type = "number"; i.min = o[3]; i.max = o[4]; i.value = Q[o[0]]; dial[o[0]] = i; y.appendChild(line(o[1], o[2], i)); });
    save(y, "Save this", function () { var b = {}, L = (D.quota && D.quota.lanes) || {}; D.lanes.forEach(function (l) { b[l] = L[l] || 0; }); Object.keys(dial).forEach(function (k) { b[k] = Number(dial[k].value); }); return api("PUT", "/quota", b).then(function (r) { if (r.status === 200) load().then(function () { changed(); }); return r; }); }); host.appendChild(y);

    var b = el("section"), acc = {}; b.appendChild(el("h2", null, "Posting")); b.appendChild(el("p", null, "Which account posts for which lane. A lane with no account stays yours to post."));
    if (!D.accounts.length) b.appendChild(el("p", null, "No accounts are connected yet."));
    D.accounts.forEach(function (x) { var plat = { YOUTUBE: "YouTube", TIKTOK: "TikTok" }[x.platform] || x.platform.charAt(0) + x.platform.slice(1).toLowerCase(); acc[x.id] = pick([["", "Not used"]].concat(D.lanes.map(function (l) { return [l, l]; })), (po.lanes || {})[x.id], "Lane for " + x.name); b.appendChild(line(x.name || x.id, plat + (x.ok ? "" : ", needs reconnecting"), acc[x.id])); });
    var yt = pick([["", "Choose first"], ["public", "Public"], ["private", "Private"]], po.youtube_privacy), tp = pick([["", "Choose first"], ["PUBLIC_TO_EVERYONE", "Everyone"], ["FOLLOWER_OF_CREATOR", "Followers"], ["MUTUAL_FOLLOW_FRIENDS", "Friends"], ["SELF_ONLY", "Only me"]], tk.privacy), tc = el("input"), tm = el("input"), pd = el("input"), pw = el("input");
    tc.type = tm.type = "checkbox"; tc.checked = !!tk.comments; tm.checked = !!tk.music_ok; pd.type = "number"; pd.min = 1; pd.max = 10; pd.value = po.per_day || 3; pw.type = "text"; pw.value = (po.windows || ["11:30", "15:30", "19:30"]).join(", ");
    b.appendChild(line("YouTube videos go up as", "Nothing goes to YouTube until you choose.", yt)); b.appendChild(line("Who sees TikToks", "Nothing goes to TikTok until you choose.", tp)); b.appendChild(line("Allow TikTok comments", null, tc)); b.appendChild(line("I accept TikTok’s Music Usage Confirmation", null, tm));
    b.appendChild(line("Posts per account per day", null, pd)); b.appendChild(line("Posting times", "Eastern, 24-hour, between 06:00 and 23:00.", pw));
    save(b, "Save posting", function () { var l = {}; Object.keys(acc).forEach(function (k) { if (acc[k].value) l[k] = acc[k].value; }); return api("PUT", "/posting", { lanes: l, youtube_privacy: yt.value, tiktok: { privacy: tp.value, comments: tc.checked, music_ok: tm.checked }, per_day: Number(pd.value), windows: pw.value.split(",") }).then(function (r) { if (r.status === 200) api("GET", "").then(function (g) { if (g.status === 200) D = g.data; }); return r; }); }); host.appendChild(b);
    host.appendChild(el("p", "st-wait", D.synced_at ? "The agents last read your answers " + time(D.synced_at) + "." : "The agents haven’t checked in here yet."));
  }

  // ── For the Studio page ───────────────────────────────────────────────
  window.Slate = {
    part: function (host, fn) { root = host; root.className = "rd st st-next"; only = true; V = "rate"; lane = ""; spot = ""; if (fn) more = fn; draw(); },
    sheet: function () { sheet = true; }, line: function () { return D ? D.line : null; }, learned: function () { return D ? D.learned : []; },
    load: load, count: function (v) { return D ? count(v) : 0; }, views: VIEWS,
    show: function (host, view, l) { root = host; root.className = "rd st"; only = false; if (view) V = view; if (l !== undefined && l !== lane) { lane = l; open = null; } draw(); },
    lanes: function () { return D ? D.lanes.map(function (l) { return { name: l, waiting: pool().filter(function (p) { return p.lane === l; }).length }; }) : []; },
    find: function (id) { open = id; }, waiting: function () { return D ? of(["review"]).map(function (p) { return { id: p.id, title: p.title, lane: p.lane }; }) : []; },
    leave: function () { root = null; turn = say = null; }, onChange: function (fn) { changed = fn; }, onMove: function (fn) { moved = fn; }, why: why, toast: toast
  };
})();
