// The seven rooms: one bar on top of every admin page.
//
// Step 1 of the TOJ OS blueprint ("the shell"): the admin site reads as one
// front door (Today) and six rooms, plus Settings. Nothing moves. Every page
// and link that works today keeps working; this bar only groups them.
// The map below is the single place that says which page lives in which room.
// Pages are added here, not hand-linked page to page.
(function () {
  "use strict";
  if (window.__tojRooms) return;
  window.__tojRooms = true;

  var ROOMS = [
    { id: "today", name: "Today", pages: [
      ["Command Center", "/admin/command-center.html"],
      ["Action Queue", "/admin/action-queue.html"],
      ["The TOJ app", "/app/"]
    ] },
    { id: "clients", name: "Clients", pages: [
      ["Campaign workspaces", "/admin/workspace.html"],
      ["Intake CRM", "/admin/intake-crm.html"],
      ["Waitlist & Pilots", "/admin/waitlist.html"],
      ["Pylon requests", "/app/#pylon"],
      ["Fellowship applications", "/app/#applications"],
      ["Creators", "/app/#creators"]
    ] },
    { id: "work", name: "Work", pages: [
      ["Bookings", "/app/#bookings"],
      ["Events", "/app/#events"],
      ["Creative Studio", "/admin/agents.html"],
      ["The Slate", "/admin/slate.html"],
      ["Studio films", "/app/#films"],
      ["Operating Systems builds", "/app/#os"]
    ] },
    { id: "library", name: "Library", pages: [
      ["Marketplace media", "/app/#market"],
      ["Taste library", "/app/#taste"],
      ["Film takedowns", "/app/#film-takedowns"]
    ] },
    { id: "money", name: "Money", pages: [
      ["Campaign Deal Graph", "/admin/campaign.html"],
      ["Subject Media Ops", "https://subject-media-ops-xow7.vercel.app/"],
      ["Money in the Door", "https://fbtrainer.tojcampaign.com/money"]
    ] },
    { id: "growth", name: "Growth", pages: [
      ["Campaign intake", "/intake.html"],
      ["Athlete intake", "/athlete-intake.html"],
      ["Pylon newsletter", "/app/#pylon-newsletter"],
      ["Campaign Builder", "/app.html"]
    ] },
    { id: "agents", name: "Agents", pages: [
      ["All agents", "/app/#agents"],
      ["Studio agents", "/admin/agents.html#agents"],
      ["Hooks Agents", "/admin/hooks-agents.html"],
      ["Diagnostic Agents", "/admin/diagnostic-agents.html"],
      ["Performance Agents", "/admin/performance-agents.html"],
      ["Studio Kits", "/admin/studio-agents.html"]
    ] },
    { id: "settings", name: "Settings", pages: [
      ["Team and invites", "/app/#team"]
    ] }
  ];

  function roomFor(path) {
    for (var i = 0; i < ROOMS.length; i++) {
      for (var j = 0; j < ROOMS[i].pages.length; j++) {
        if (ROOMS[i].pages[j][1] === path) return ROOMS[i].id;
      }
    }
    return null;
  }

  var CSS =
    ".tojr{position:relative;z-index:50;display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding:6px 12px;" +
    "background:#0E1A2A;border-bottom:1px solid #26354A;font:500 14px/1.3 Archivo,'Helvetica Neue',Arial,sans-serif;color:#F5F1E8}" +
    ".tojr *{box-sizing:border-box}" +
    ".tojr-mark{font-weight:700;letter-spacing:.04em;margin-right:8px;color:#E2B864;text-decoration:none}" +
    ".tojr details{position:relative}" +
    ".tojr summary{list-style:none;cursor:pointer;min-height:40px;display:flex;align-items:center;padding:0 12px;border-radius:8px;color:#DCD7CC}" +
    ".tojr summary::-webkit-details-marker{display:none}" +
    ".tojr summary:hover,.tojr details[open] summary{background:#1C2B41;color:#F5F1E8}" +
    ".tojr .on summary{color:#F5F1E8;box-shadow:inset 0 -2px 0 #E2B864}" +
    ".tojr summary:focus-visible,.tojr a:focus-visible{outline:2px solid #E2B864;outline-offset:2px}" +
    ".tojr-menu{position:absolute;top:44px;left:0;min-width:230px;padding:6px;background:#142134;border:1px solid #33445E;border-radius:10px;" +
    "box-shadow:0 10px 30px rgba(0,0,0,.35);display:flex;flex-direction:column}" +
    ".tojr-menu a{display:block;padding:9px 10px;border-radius:6px;color:#F5F1E8;text-decoration:none}" +
    ".tojr-menu a:hover{background:#1C2B41}" +
    ".tojr-menu a[aria-current]{color:#E2B864;font-weight:700}" +
    ".tojr-ext{color:#BDB8AD;font-size:12px}";

  // On the Studio's own page the rooms fold into one menu in its bar, so there
  // is one bar on the page and not two (studio-bar.js leaves the spot).
  function fold(spot) {
    var path = location.pathname + (location.hash === "#agents" ? "#agents" : "");
    ROOMS.forEach(function (room) {
      var d = document.createElement("div"), h = document.createElement("h3");
      h.textContent = room.name; d.appendChild(h);
      room.pages.forEach(function (p) {
        var a = document.createElement("a"); a.href = p[1]; a.textContent = p[0] + (/^https:/.test(p[1]) ? " (own login)" : "");
        if (p[1] === path) a.setAttribute("aria-current", "page");
        if (/^https:/.test(p[1])) { a.target = "_blank"; a.rel = "noopener"; }
        d.appendChild(a);
      });
      spot.appendChild(d);
    });
  }

  function build() {
    var spot = document.getElementById("sb-rooms");
    if (spot) return fold(spot);
    var path = location.pathname;
    var current = roomFor(path);
    var style = document.createElement("style");
    style.textContent = CSS;
    document.head.appendChild(style);

    var nav = document.createElement("nav");
    nav.className = "tojr";
    nav.setAttribute("aria-label", "Rooms");

    var mark = document.createElement("a");
    mark.className = "tojr-mark";
    mark.href = "/admin/command-center.html";
    mark.textContent = "TOJ OS";
    nav.appendChild(mark);

    ROOMS.forEach(function (room) {
      var d = document.createElement("details");
      if (room.id === current) d.className = "on";
      var s = document.createElement("summary");
      s.textContent = room.name;
      d.appendChild(s);
      var menu = document.createElement("div");
      menu.className = "tojr-menu";
      room.pages.forEach(function (p) {
        var a = document.createElement("a");
        a.href = p[1];
        a.textContent = p[0];
        if (p[1] === path) a.setAttribute("aria-current", "page");
        if (/^https:\/\//.test(p[1])) {
          a.target = "_blank";
          a.rel = "noopener";
          var ext = document.createElement("span");
          ext.className = "tojr-ext";
          ext.textContent = " (own login)";
          a.appendChild(ext);
        }
        menu.appendChild(a);
      });
      d.appendChild(menu);
      d.addEventListener("toggle", function () {
        if (!d.open) return;
        nav.querySelectorAll("details[open]").forEach(function (o) { if (o !== d) o.open = false; });
      });
      nav.appendChild(d);
    });

    document.addEventListener("click", function (e) {
      if (!nav.contains(e.target)) nav.querySelectorAll("details[open]").forEach(function (o) { o.open = false; });
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") nav.querySelectorAll("details[open]").forEach(function (o) { o.open = false; });
    });

    document.body.insertBefore(nav, document.body.firstChild);
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { ROOMS: ROOMS, roomFor: roomFor };
    return;
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", build);
  else build();
})();
