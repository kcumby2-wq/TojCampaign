// The Studio's bar: Now, Rate, Rooms, Agents. The same bar on the Studio page
// (agents.html, studio.js) and, for Kyron only, on a client room
// (workspace.html). Partners never see it: a room draws it only after the
// server says the visitor is the owner.
//
//   StudioBar.draw(host, { on, find, out, rooms })   on = now | rate | rooms | agents
//   StudioBar.counts({ rate, rooms, agents })
(function () {
  "use strict";
  var HOME = "/admin/agents.html", TABS = [["now", "Now"], ["rate", "Rate"], ["rooms", "Rooms"], ["agents", "Agents"]], links = {}, clock = null;
  function el(t, c, x) { var n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = String(x); return n; }
  function tick() { if (clock) clock.textContent = new Date().toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }) + " Eastern"; }

  function draw(host, o) {
    host.textContent = ""; host.className = "sb"; links = {};
    var mark = el("a", "sb-mark", "TOJ Studio"); mark.href = HOME + "#now"; host.appendChild(mark);
    var nav = el("nav"); nav.setAttribute("aria-label", "Studio");
    TABS.forEach(function (t) { var a = el("a", null, t[1]); a.href = HOME + "#" + t[0]; if (o.on === t[0]) a.setAttribute("aria-current", "page"); links[t[0]] = a; nav.appendChild(a); });
    host.appendChild(nav);
    var end = el("div", "sb-end"); host.appendChild(end);
    clock = el("span", "sb-clock say-tight"); end.appendChild(clock); tick();
    if (o.find) { var f = el("button", "sb-find", "Find"); f.type = "button"; f.appendChild(el("kbd", null, /Mac|iP/.test(navigator.platform || "") ? "⌘ K" : "Ctrl K")); f.addEventListener("click", o.find); end.appendChild(f); }
    // The rest of the admin site, folded into one menu (rooms.js fills it).
    if (o.rooms) {
      var d = el("details", "sb-os"), m = el("div", "sb-menu"); d.appendChild(el("summary", null, "TOJ OS")); m.id = "sb-rooms"; d.appendChild(m); end.appendChild(d);
      document.addEventListener("click", function (e) { if (d.open && (!d.contains(e.target) || e.target.tagName === "A")) d.open = false; });
      document.addEventListener("keydown", function (e) { if (e.key === "Escape" && d.open) { d.open = false; d.firstChild.focus(); } });
    }
    if (o.out) { var b = el("button", "sb-out", "Sign out"); b.type = "button"; b.addEventListener("click", o.out); end.appendChild(b); }
  }
  function at(id) { Object.keys(links).forEach(function (k) { if (k === id) links[k].setAttribute("aria-current", "page"); else links[k].removeAttribute("aria-current"); }); }
  function counts(c) {
    Object.keys(links).forEach(function (k) {
      var a = links[k], b = a.querySelector("b"), n = c[k];
      if (!n) { if (b) b.remove(); return; }
      if (!b) { b = el("b", k === "agents" ? "off" : ""); a.appendChild(b); }
      b.textContent = n; b.title = { rate: "waiting for your answer", rooms: "waiting on you in the rooms", agents: "agents need a look" }[k] || "";
    });
  }
  setInterval(tick, 10000);
  window.StudioBar = { draw: draw, at: at, counts: counts };
})();
