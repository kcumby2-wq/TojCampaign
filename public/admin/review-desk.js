// The Review tab of a client room: every film in a row, and one at a time on
// its own timeline, where a note lands on the exact second and the answer is
// always one of three: Yes, Change it, No. workspace.html hands it the room's
// videos and its own helpers (api, banner, el); the rules live on the server
// (routes/workspace-studio.js). Nothing here posts anything.
(function () {
  "use strict";
  var NS = "http://www.w3.org/2000/svg";
  var PLAY = "M4 2l14 8-14 8z", PAUSE = "M4 2h4v16H4zM12 2h4v16h-4z";
  var OPEN = ["review", "approved", "changes", "no", "cleared"];
  var stop = null; // ends the film that's on the desk: its loop, its frames
  var keep = {}; // per room: which film was open, and words not sent yet

  function rest(T) { return Math.min(5.2, T * 0.3); }
  function clock(t, tenths) { t = Math.max(0, t || 0); var s = Math.floor(t); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0") + (tenths ? "." + Math.floor((t - s) * 10 + 1e-6) : ""); }

  // Where a film stands, for the person looking. you: it waits on them. Who
  // can only read a room is told what it waits on, never that it's them.
  function stand(x, owner, acts) {
    if (!owner && !acts && x.status === "review") return { say: "Waiting on the room.", short: "Waiting on the room", tone: "", cls: "" };
    if (!owner && !acts && x.status === "approved") return { say: "The room said yes. Kyron’s yes is next.", short: "Waiting on Kyron", tone: "yes", cls: "" };
    var s = x.status, early = s === "review" && !!x.cleared_at;
    if (owner) {
      if (s === "review") return early ? { say: "You said yes. Now it waits on the room.", short: "Waiting on the room", mine: "yes", tone: "yes", cls: "" } : { say: "Waiting for you. The room hasn’t answered yet.", short: "Waiting for you", you: true, tone: "you", cls: "is-you" };
      if (s === "approved") return { say: "The room said yes. Waiting for you.", short: "Waiting for you", you: true, tone: "you", cls: "is-you" };
    } else {
      if (s === "review") return { say: early ? "Kyron said yes. Waiting for you." : "Waiting for you.", short: "Waiting for you", you: true, tone: "you", cls: "is-you" };
      if (s === "approved") return { say: "You said yes. Kyron’s yes is next.", short: "Waiting on Kyron", mine: "yes", tone: "yes", cls: "" };
    }
    return {
      cleared: { say: "Both yeses are in. It’s cleared to post.", short: "Cleared to post", mine: "yes", tone: "yes", cls: "is-yes" },
      changes: { say: "Change asked for. The next version shows up here.", short: "Change asked for", mine: "fix", tone: "fix", cls: "is-fix" },
      no: { say: "No. It won’t go out.", short: "Not going out", mine: "no", tone: "", cls: "is-off" },
      posted: { say: "Posted.", short: "Posted", tone: "yes", cls: "is-yes" },
    }[s] || { say: x.status_label, short: x.status_label, tone: "", cls: "" };
  }

  function draw(m, d, h) {
    if (stop) stop();
    var el = h.el, slug = h.slug, mem = keep[slug] || (keep[slug] = { id: null, words: {} });
    var all = (d.reviews || []).filter(function (x) { return x.status !== "replaced" && x.status !== "removed"; });
    var rank = function (x) { return stand(x, h.owner, d.can_act).you ? 0 : { review: 1, approved: 1, changes: 2, cleared: 3, no: 5, posted: 4 }[x.status]; };
    all = all.map(function (x, i) { return [rank(x), i, x]; }).sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; }).map(function (r) { return r[2]; });
    var yours = all.filter(function (x) { return stand(x, h.owner, d.can_act).you; });
    var root = el("section", "rd"); root.setAttribute("aria-label", "Review"); m.appendChild(root);
    var top = el("div", "rd-top"); top.appendChild(el("h2", null, "Review"));
    top.appendChild(el("p", null, !all.length ? (h.owner ? "No films yet. Add the first one below." : "No films yet. The next one shows here when it’s ready.")
      : (yours.length ? (yours.length === 1 ? "1 film is" : yours.length + " films are") + " waiting for you. " : d.can_act ? "Nothing is waiting for you. " : "") + "A film can be posted after two yeses: " + (d.can_act && !h.owner ? "yours" : "the room’s") + " and Kyron’s."));
    root.appendChild(top);
    if (!all.length) return;

    var reel = el("div", "rd-reel"); reel.setAttribute("role", "group"); reel.setAttribute("aria-label", "Films in this room"); root.appendChild(reel);
    var spot = el("div"); root.appendChild(spot);
    var looks = "IntersectionObserver" in window ? new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { looks.unobserve(e.target); e.target.src = e.target.dataset.src; } }); }, { root: reel, rootMargin: "0px 300px" }) : null;
    var tabs = all.map(function (x) {
      var st = stand(x, h.owner, d.can_act), b = el("button", st.cls); b.type = "button"; b.dataset.id = x.id;
      var pic = el("span", "pic"); b.appendChild(pic);
      if (x.url) {
        var v = document.createElement("video"); v.muted = true; v.playsInline = true; v.setAttribute("playsinline", ""); v.preload = "metadata"; v.tabIndex = -1; v.setAttribute("aria-hidden", "true");
        v.dataset.src = x.url + "#t=" + (x.timeline ? rest(x.timeline.seconds) : 1.5); pic.appendChild(v);
        if (looks) looks.observe(v); else v.src = v.dataset.src;
      }
      b.appendChild(el("span", "bar")); b.appendChild(el("span", "t", x.title)); b.appendChild(el("span", "s", st.short));
      b.addEventListener("click", function () { pick(x); });
      reel.appendChild(b); return b;
    });
    function pick(x, quiet) {
      mem.id = x.id;
      tabs.forEach(function (b) { b.setAttribute("aria-current", b.dataset.id === x.id ? "true" : "false"); });
      if (stop) stop();
      spot.textContent = ""; spot.appendChild(desk(x, d, h, mem));
      if (!quiet) { var b = tabs.find(function (t) { return t.dataset.id === x.id; }); if (b.scrollIntoView) b.scrollIntoView({ block: "nearest", inline: "nearest" }); }
    }
    pick(all.find(function (x) { return x.id === mem.id; }) || all[0], true);
  }

  function desk(x, d, h, mem) {
    var el = h.el, st = stand(x, h.owner, d.can_act), base = "/" + h.slug + "/reviews/" + x.id, open = OPEN.indexOf(x.status) >= 0, act = d.can_act && open;
    var tl = x.timeline || null, T = tl ? tl.seconds : 0, v = null, alive = true, raf = 0, at = 0, fresh = true;
    var root = el("div", "rd-desk");
    var say = el("p", "rd-say " + st.tone, st.say); say.setAttribute("role", "status");
    function tell(t, tone) { say.className = "rd-say " + (tone || ""); say.textContent = t; }

    // ── The film ──────────────────────────────────────────────────────
    var film = el("div", "rd-film"); root.appendChild(film);
    var play = null, icon = null;
    if (x.url) {
      v = document.createElement("video"); v.src = x.url; v.preload = "metadata"; v.playsInline = true; v.setAttribute("playsinline", ""); v.setAttribute("aria-label", x.title);
      film.appendChild(v);
      play = el("button", "rd-play"); play.type = "button"; play.setAttribute("aria-label", "Play");
      var sv = document.createElementNS(NS, "svg"); sv.setAttribute("viewBox", "0 0 20 20"); sv.setAttribute("aria-hidden", "true"); icon = document.createElementNS(NS, "path"); icon.setAttribute("d", PLAY); sv.appendChild(icon); play.appendChild(sv); film.appendChild(play);
      var toggle = function () { if (v.paused) { if (fresh || (T && v.currentTime > T - 0.15)) v.currentTime = 0; fresh = false; var p = v.play(); if (p && p.catch) p.catch(function () {}); } else v.pause(); };
      play.addEventListener("click", toggle); v.addEventListener("click", toggle);
      v.addEventListener("play", function () { icon.setAttribute("d", PAUSE); play.setAttribute("aria-label", "Pause"); cancelAnimationFrame(raf); loop(); });
      v.addEventListener("pause", function () { icon.setAttribute("d", PLAY); play.setAttribute("aria-label", "Play"); cancelAnimationFrame(raf); move(v.currentTime); });
      v.addEventListener("seeked", function () { if (v.paused) move(v.currentTime); });
      v.addEventListener("loadedmetadata", function () {
        if (v.videoWidth > v.videoHeight) root.classList.add("wide");
        if (isFinite(v.duration) && v.duration > 0) T = v.duration;
        // It rests on a frame worth looking at; the first play starts at the top.
        rule(); if (fresh) { try { v.currentTime = rest(T); } catch (e) {} } frames();
      });
      v.addEventListener("error", function () { if (alive) tell("This film isn’t loading right now. Reload the page in a minute."); });
    } else film.appendChild(el("div", "none", h.demo ? "In a real room, the film plays here." : "This film isn’t loading right now. Reload the page in a minute."));
    function loop() { if (!alive) return; move(v.currentTime); raf = requestAnimationFrame(loop); }
    function goTo(t) { fresh = false; t = Math.max(0, Math.min(T || t, t)); if (v) { try { v.currentTime = t; } catch (e) {} } move(t); }

    // ── Your answer ───────────────────────────────────────────────────
    var main = el("div", "rd-main"); root.appendChild(main);
    var head = el("div"); head.appendChild(el("h1", null, x.title));
    if (x.caption) { var cap = el("p", "cap", x.caption); cap.style.marginTop = "10px"; head.appendChild(cap); }
    main.appendChild(head);
    var words = null, busy = false, keys = [];
    function lock(on) { busy = on; keys.forEach(function (k) { k.disabled = on; }); }
    function send(path, body, ok, next, method) {
      if (busy) return; lock(true); h.banner("");
      h.api(method || "POST", base + path, body).then(function (r) {
        lock(false);
        if (r.status >= 300) return h.banner(h.say(r), "bad");
        if (path !== "/clear" || body.yes !== undefined) delete mem.words[x.id];
        // An answer brings up the next film that waits on you.
        if (next) { var list = (d.reviews || []).filter(function (y) { return y.id !== x.id && stand(y, h.owner, d.can_act).you; }); mem.id = list.length ? list[0].id : x.id; }
        h.banner(ok, "ok"); h.refresh();
      }, function () { lock(false); h.banner("That didn’t go through. Check your connection and try again.", "bad"); });
    }
    function key(label, cls, fn) { var b = el("button", "rd-key " + cls + (st.mine === cls ? " on" : ""), label); b.type = "button"; if (st.mine === cls) b.setAttribute("aria-pressed", "true"); b.addEventListener("click", fn); keys.push(b); return b; }
    if (act) {
      var row = el("div", "rd-keys"); row.setAttribute("role", "group"); row.setAttribute("aria-label", "Your answer");
      // Kyron says yes for himself, before or after the room.
      if (st.mine !== "yes") row.appendChild(key("Yes", "yes", function () {
        if (h.owner) send("/clear", {}, x.status === "approved" ? "Yes. It’s cleared to post." : "Yes. Now it waits on the room.", true);
        else send("/answer", { answer: "approve", note: words.value }, x.cleared_at ? "Yes. It’s cleared to post." : "Yes. Kyron’s yes is next.", true);
      }));
      if (x.status !== "changes") row.appendChild(key("Change it", "fix", function () {
        var said = words.value.trim(), pinned = (x.notes || []).some(function (n) { return n.kind === "note" && n.by === "You"; });
        if (!said && !pinned) { tell("Say what to change, then press Change it again.", "fix"); words.focus(); return; }
        send("/answer", { answer: "changes", note: said || "See my notes on the timeline.", at_second: said && v ? Math.floor(at) : null }, "Sent. The next version shows up here.", true);
      }));
      if (x.status !== "no") row.appendChild(key("No", "no", function () { send("/answer", { answer: "no", note: words.value }, "No. It won’t go out.", true); }));
      if (row.childNodes.length) main.appendChild(row);
    }
    main.appendChild(say);
    if (x.posted_url) { var pu = el("p"); pu.appendChild(h.outLink(x.posted_url, "See the post")); main.appendChild(pu); }

    var stamp = null;
    if (act) {
      var nb = el("div", "rd-note"), wrap = el("div"), lab = el("label"); words = el("textarea"); words.id = "rd-words"; words.maxLength = 2000; words.placeholder = "What should change right here?"; words.value = mem.words[x.id] || "";
      lab.htmlFor = "rd-words"; lab.appendChild(document.createTextNode(v ? "Note at " : "Note")); stamp = el("b", null, v ? "0:00" : ""); lab.appendChild(stamp);
      words.addEventListener("input", function () { mem.words[x.id] = words.value; });
      wrap.appendChild(lab); wrap.appendChild(words); nb.appendChild(wrap);
      var pinIt = el("button", "rd-small", v ? "Pin it" : "Add it"); pinIt.type = "button"; keys.push(pinIt);
      pinIt.addEventListener("click", function () { if (!words.value.trim()) { tell("Write the note first."); words.focus(); return; } send("/notes", { body: words.value, at_second: v ? Math.floor(at) : null }, "Note pinned" + (v ? " at " + clock(at) : "") + "."); });
      nb.appendChild(pinIt); main.appendChild(nb);
    }
    var notes = x.notes || [];
    if (notes.length) {
      var nl = el("div"); nl.appendChild(el("h2", null, "Notes on this film")); var ul = el("ul", "rd-notes");
      notes.forEach(function (n) {
        var li = el("li");
        if (n.at_second != null) { var t = el("button", "at", clock(n.at_second)); t.type = "button"; t.setAttribute("aria-label", "Go to " + clock(n.at_second)); t.addEventListener("click", function () { goTo(n.at_second); }); li.appendChild(t); }
        var said = n.kind === "answer" ? { approve: "said yes", clear: "said yes to post it", changes: "asked for a change", no: "said no" }[n.answer] : "", b = el("div");
        if (n.body) b.appendChild(el("span", n.answer === "changes" ? "fix" : null, n.body));
        b.appendChild(el("span", "who", (n.by || "Someone") + (said ? " " + said : "") + ", " + h.fmt(n.created_at))); li.appendChild(b); ul.appendChild(li);
      });
      nl.appendChild(ul); main.appendChild(nl);
    }
    if (h.owner && open) main.appendChild(ownerMore());

    // Kyron only: what isn't an answer of his own.
    function ownerMore() {
      var box = el("div");
      if (x.status === "cleared") {
        var p = el("details"); p.open = true; p.appendChild(el("summary", null, "It’s up"));
        var url = el("input"); url.type = "url"; url.placeholder = "https:// link to the post (optional)"; url.setAttribute("aria-label", "Link to the post"); p.appendChild(url);
        var mb = el("button", "rd-small", "Mark it posted"); mb.type = "button"; keys.push(mb); mb.addEventListener("click", function () { send("/posted", { url: url.value.trim() || null }, "Marked posted."); }); p.appendChild(mb); box.appendChild(p);
      }
      if (x.status !== "approved" && x.status !== "cleared") {
        var o = el("details"); o.appendChild(el("summary", null, "The room said yes another way"));
        o.appendChild(el("p", null, "By text, by phone or in person. Write how it came, and it counts as the room’s yes."));
        var how = el("input"); how.type = "text"; how.maxLength = 300; how.placeholder = "By text, Dec 20"; how.setAttribute("aria-label", "How they said yes"); o.appendChild(how);
        var ob = el("button", "rd-small", "Record the room’s yes"); ob.type = "button"; keys.push(ob); ob.addEventListener("click", function () { send("/answer", { answer: "approve", note: how.value }, x.cleared_at && x.status === "review" ? "Recorded. It’s cleared to post." : "Recorded. Now it waits for you."); }); o.appendChild(ob); box.appendChild(o);
      }
      if (x.status === "review" && x.cleared_at) { var bk = el("button", "rd-small", "Take back my yes"); bk.type = "button"; keys.push(bk); bk.addEventListener("click", function () { send("/clear", { yes: false }, "Taken back. It waits for you again."); }); bk.style.margin = "10px 0"; box.appendChild(bk); }
      var td = el("details"); td.appendChild(el("summary", null, "Take it down"));
      td.appendChild(el("p", null, "Deletes this film’s file and every earlier version of it from the room, for good. The master in Dropbox stays: remove that yourself if consent was pulled."));
      td.appendChild(h.twoTaps("Delete it from the room", "Tap again to delete it for good", function () { send("/remove", {}, "Deleted from the room."); })); box.appendChild(td);
      return box;
    }

    // ── What was measured ─────────────────────────────────────────────
    var facts = el("aside", "rd-facts"); root.appendChild(facts); facts.setAttribute("aria-label", "Measured on the file"); facts.appendChild(el("h2", null, "Measured on the file"));
    function fact(big, line, off) { var b = el("div"); if (big) b.appendChild(el("div", "rd-big" + (off ? " off" : ""), big)); if (line) b.appendChild(el("p", null, line)); facts.appendChild(b); return b; }
    var minus = function (n) { return (n < 0 ? "−" : "") + Math.abs(n).toFixed(1); };
    if (tl && tl.lufs != null) {
      fact(minus(tl.lufs) + " LUFS", "Sound level. The target is −14.", Math.abs(tl.lufs + 14) > 1);
      if (tl.peak != null) fact(minus(tl.peak) + " dB", "Loudest peak. The limit is −1.", tl.peak > -1);
    } else if (tl && tl.silent) fact("No sound", "This one plays silent.");
    else if (h.owner && v) {
      var ms = fact(null, "The sound isn’t measured yet."), mbtn = el("button", "rd-small", "Measure it"); mbtn.type = "button"; mbtn.style.marginTop = "8px"; ms.appendChild(mbtn);
      mbtn.addEventListener("click", function () {
        mbtn.disabled = true; mbtn.textContent = "Listening…";
        fetch(x.url).then(function (r) { if (!r.ok) throw 0; return r.arrayBuffer(); }).then(function (b) { return measure(b, T); }).then(function (got) { return h.api("PUT", base + "/timeline", merge(tl, got)); })
          .then(function (r) { if (!alive) return; if (r.status >= 300) { h.banner(h.say(r), "bad"); mbtn.disabled = false; mbtn.textContent = "Measure it"; return; } h.refresh(); })
          .catch(function () { if (alive) { mbtn.disabled = false; mbtn.textContent = "Try again"; } });
      });
    } else fact(null, "The sound isn’t measured yet.");
    if (tl && tl.footage != null) { var ft = Math.round(tl.footage); fact(ft + " / " + (100 - ft), "Real footage to generated light."); }
    fact("On file", "Consent for everyone on screen.");
    if (x.saved_to) fact(null, "Master: " + x.saved_to);
    if (v && st.you && !(tl && tl.silent)) { var ear = el("div"); ear.appendChild(el("p", "hear", "Play it with the sound on before you answer.")); facts.appendChild(ear); }

    // ── The timeline ──────────────────────────────────────────────────
    var time = el("div", "rd-time"); root.appendChild(time);
    var tr = el("div", "rd-tracks"); time.appendChild(tr);
    function track(label, cls) { tr.appendChild(el("div", "l " + cls.replace("rd-", "l-"), label)); var r = el("div", "r " + cls); tr.appendChild(r); return r; }
    var ruler = track("", "rd-ruler"), pics = track("Picture", "rd-pics"), lines = [];
    var pc = function (t) { return (T ? Math.max(0, Math.min(100, t / T * 100)) : 0).toFixed(3) + "%"; };
    function span(host, cls, s, text) { var n = el("span", cls, text); n.style.left = (s.a / tl.seconds * 100) + "%"; n.style.width = ((s.b - s.a) / tl.seconds * 100) + "%"; host.appendChild(n); return n; }
    if (tl && tl.clips) { var c = track("Clips", "rd-clips"); tl.clips.forEach(function (s) { span(c, "rd-clip", s, s.name).title = s.name; }); }
    if (tl && tl.light) { var g = track("Light", "rd-lights"); tl.light.forEach(function (s) { span(g, "rd-light", s).title = "Generated light, nobody in it"; }); }
    if (tl && tl.wave) {
      var w = track("Sound", "rd-wave"), s2 = document.createElementNS(NS, "svg"), p2 = document.createElementNS(NS, "path"); s2.setAttribute("viewBox", "0 0 " + tl.wave.length + " 100"); s2.setAttribute("preserveAspectRatio", "none"); s2.setAttribute("aria-hidden", "true");
      p2.setAttribute("d", tl.wave.map(function (n, i) { var u = Math.max(1, n * 0.48); return "M" + (i + 0.14) + " " + (50 - u) + "h.72v" + (u * 2) + "h-.72z"; }).join("")); s2.appendChild(p2); w.appendChild(s2);
    }
    var heard = null;
    if (tl && tl.lines) {
      var host = track("Voice", "rd-lines");
      tl.lines.forEach(function (s, i) {
        // A line may run on to the right until the next one starts.
        var next = tl.lines[i + 1], n = span(host, "rd-line", { a: s.a, b: Math.min(tl.seconds, next ? next.a : s.b + tl.seconds * 0.08) }, "“" + s.text + "”"); lines.push([s, n]);
      });
      heard = el("p", "rd-heard"); time.appendChild(heard);
    }
    var hd = el("div", "rd-head"), bar = el("div", "rd-bar"), flag = el("div", "rd-flag", "0:00.0"); hd.appendChild(bar); hd.appendChild(flag); tr.appendChild(hd);
    var seek = document.createElement("input"); seek.type = "range"; seek.className = "rd-seek"; seek.min = 0; seek.step = 0.04; seek.max = T || 1; seek.value = 0; seek.setAttribute("aria-label", "Where you are in the film"); seek.disabled = !v; tr.appendChild(seek);
    seek.addEventListener("input", function () { goTo(Number(seek.value)); });
    seek.addEventListener("keydown", function (e) { if (e.key === " " && v) { e.preventDefault(); toggle(); } });
    notes.forEach(function (n) { if (n.at_second == null) return; var p = el("button", "rd-pin"); p.type = "button"; p.dataset.at = n.at_second; p.title = n.body || ""; p.setAttribute("aria-label", "Note at " + clock(n.at_second) + ": " + (n.body || "")); p.addEventListener("click", function () { goTo(n.at_second); }); ruler.appendChild(p); });
    function rule() {
      if (!T) return;
      seek.max = T;
      ruler.querySelectorAll(".rd-tick").forEach(function (n) { n.remove(); });
      var step = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find(function (s) { return T / s <= 12; }) || 1200;
      for (var t = 0; t < T - step * 0.25; t += step) { var k = el("span", "rd-tick", clock(t)); k.style.left = pc(t); ruler.appendChild(k); }
      ruler.querySelectorAll(".rd-pin").forEach(function (p) { p.style.left = pc(Number(p.dataset.at)); });
      move(at);
    }
    function move(t) {
      at = t || 0;
      var left = pc(at), far = T && at / T > 0.93; bar.style.left = left; flag.style.left = left; flag.style.transform = far ? "translateX(-100%)" : ""; flag.textContent = clock(at, true);
      seek.value = at; seek.setAttribute("aria-valuetext", clock(at, true)); if (stamp && v) stamp.textContent = clock(at);
      var now = "";
      lines.forEach(function (l) { var on = at >= l[0].a && at < l[0].b; l[1].classList.toggle("on", on); if (on) now = l[0].text; });
      if (heard) heard.textContent = now ? "“" + now + "”" : "";
    }

    // The film's own frames, in order, drawn from a second quiet copy of it.
    var ghost = null;
    function frames() {
      if (ghost || !T || !alive) return;
      var box = pics.getBoundingClientRect(); if (!box.width) return;
      var dpr = Math.min(2, window.devicePixelRatio || 1), n = Math.max(8, Math.min(26, Math.round(box.width / (v.videoWidth > v.videoHeight ? 96 : 46))));
      var cv = document.createElement("canvas"); cv.width = Math.round(box.width * dpr); cv.height = Math.round(box.height * dpr); cv.setAttribute("role", "img"); cv.setAttribute("aria-label", "Frames from the film, in order"); pics.appendChild(cv);
      var g = cv.getContext("2d"), i = 0, cw = cv.width / n, timer = 0;
      ghost = document.createElement("video"); ghost.muted = true; ghost.playsInline = true; ghost.preload = "auto"; ghost.src = x.url;
      function next() { clearTimeout(timer); if (!alive || !ghost || i >= n) return end(); timer = setTimeout(function () { i++; next(); }, 5000); ghost.currentTime = Math.min(T - 0.05, (i + 0.5) / n * T); }
      function end() { clearTimeout(timer); if (ghost) { ghost.removeAttribute("src"); ghost.load(); } }
      ghost.addEventListener("loadeddata", next, { once: true });
      ghost.addEventListener("seeked", function () {
        if (!alive) return end();
        var vw = ghost.videoWidth, vh = ghost.videoHeight, sw = Math.min(vw, vh * cw / cv.height), sh = sw * cv.height / cw;
        try { g.drawImage(ghost, (vw - sw) / 2, Math.max(0, (vh - sh) * 0.35), sw, sh, Math.floor(i * cw), 0, Math.ceil(cw), cv.height); } catch (e) {}
        i++; next();
      });
    }
    stop = function () { alive = false; cancelAnimationFrame(raf); if (v) { v.pause(); v.removeAttribute("src"); v.load(); } if (ghost) { ghost.removeAttribute("src"); ghost.load(); ghost = null; } stop = null; };
    rule(); move(0);
    if (!v && !tl) time.remove(); // nothing to draw
    return root;
  }

  // ── Measuring a film's sound, in the browser ─────────────────────────
  // Loudness the way broadcasters measure it (ITU-R BS.1770: two filters,
  // 400 ms blocks, two gates), its loudest peak, and a wave to draw.
  function merge(old, got) { var o = {}; [old || {}, got].forEach(function (s) { Object.keys(s).forEach(function (k) { if (s[k] != null) o[k] = s[k]; }); }); return o; }
  function measure(bytes, seconds) {
    var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext, RATE = 48000;
    if (!OAC) return Promise.reject(new Error("no audio"));
    return new Promise(function (ok, no) { var p = new OAC(2, RATE, RATE).decodeAudioData(bytes, ok, no); if (p && p.catch) p.catch(no); }).then(function (a) {
      var ch = Math.min(2, a.numberOfChannels), n = a.length, c = new OAC(ch, n, RATE), src = c.createBufferSource(), i, j, k;
      src.buffer = a;
      src.connect(c.createIIRFilter([1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585])).connect(c.createIIRFilter([1, -2, 1], [1, -1.99004745483398, 0.99007225036621])).connect(c.destination);
      src.start();
      // The peak between samples: the same sound at four times the rate.
      var fine = n / RATE <= 90 ? (function () { try { var f = new OAC(ch, n * 4, RATE * 4), s = f.createBufferSource(); s.buffer = a; s.connect(f.destination); s.start(); return f.startRendering().catch(function () { return a; }); } catch (e) { return a; } })() : a;
      return Promise.all([c.startRendering(), fine]).then(function (r) {
        var hop = RATE / 10, steps = Math.floor(n / hop), e = new Float64Array(steps), pk = 0, wave = [], W = 240, data;
        for (k = 0; k < ch; k++) { data = r[0].getChannelData(k); for (i = 0; i < steps; i++) { var s = 0; for (j = i * hop; j < (i + 1) * hop; j++) s += data[j] * data[j]; e[i] += s / hop; } }
        var z = []; for (i = 0; i + 4 <= steps; i++) z.push((e[i] + e[i + 1] + e[i + 2] + e[i + 3]) / 4);
        var L = function (p) { return -0.691 + 10 * Math.log10(p || 1e-15); }, mean = function (l) { return l.reduce(function (x, y) { return x + y; }, 0) / (l.length || 1); };
        var loud = z.filter(function (p) { return L(p) > -70; });
        var gate = L(mean(loud)) - 10; loud = loud.filter(function (p) { return L(p) > gate; });
        for (k = 0; k < Math.min(ch, r[1].numberOfChannels); k++) { data = r[1].getChannelData(k); for (i = 0; i < data.length; i++) { s = Math.abs(data[i]); if (s > pk) pk = s; } }
        data = a.getChannelData(0); for (i = 0; i < W; i++) { var m = 0, z1 = Math.floor((i + 1) * n / W); for (j = Math.floor(i * n / W); j < z1; j++) { s = Math.abs(data[j]); if (s > m) m = s; } wave.push(Math.min(100, Math.round(100 * Math.pow(m, 0.7)))); }
        var out = { seconds: seconds || n / RATE };
        if (!loud.length) out.silent = true; else { out.lufs = Math.round(L(mean(loud)) * 10) / 10; out.peak = Math.round(20 * Math.log10(pk || 1e-7) * 10) / 10; out.wave = wave; }
        return out;
      });
    }, function () { if (!seconds) throw new Error("no sound"); return { seconds: seconds, silent: true }; });
  }

  window.ReviewDesk = { draw: draw, measure: measure, leave: function () { if (stop) stop(); } };
})();
