/* The seven rooms in the TOJ app (TOJ OS step 1, the shell, part 2).
 *
 *   #rooms        every room you can open, with what it holds
 *   #room/<id>    one room: its screens, filtered by your role and tools
 *
 * Nothing moves: each row opens a screen that already exists, and its own
 * guard still decides who gets in. This file only groups them, and it is
 * the one place that says which screen lives in which room. The admin
 * site's bar (public/admin/rooms.js) uses the same rooms and order.
 */
(function () {
  "use strict";

  // [label, href, what it holds, who sees the row]
  // who: "any" | "owner" | "member" | "tool:<t>" | "member+tool:<t>"
  var ROOMS = [
    { id: "today", name: "Today", line: "What needs you, first", rows: [
      ["Today", "#today", "Fires, decisions, your schedule", "any"],
      ["Action Queue", "#queue", "Every decision waiting on you", "owner"]
    ] },
    { id: "clients", name: "Clients", line: "People and organizations, across brands", rows: [
      ["Pylon requests", "#pylon", "Coverage, transcripts, the Concierge, applications", "owner"],
      ["Fellowship applications", "#applications", "Applicants and where each one stands", "owner"],
      ["Creators", "#creators", "The Creator Club: pages, QR codes, event sales", "tool:creators"]
    ] },
    { id: "work", name: "Work", line: "Everything with a date", rows: [
      ["Bookings", "#bookings", "Subject Medias sessions", "owner"],
      ["Events", "#events", "Plans, crews, the roster, live, tags", "tool:gfs"],
      ["Distribution desk", "#gfs-desk", "Approve, deliver, list, take down", "tool:gfs"],
      ["Studio Kits", "#studio", "Kits, briefs, refreshes", "tool:studio"],
      ["Films", "#films", "A room for every film", "member+tool:studio"],
      ["Operating Systems", "#os", "The TOJ method, run per client", "tool:os"]
    ] },
    { id: "library", name: "Library", line: "Files, with their consent and proof", rows: [
      ["Marketplace", "#market", "Event media families can buy", "tool:market"],
      ["Taste library", "#taste", "Work worth learning from", "member+tool:studio"],
      ["Film takedowns", "#film-takedowns", "Removals and their proof", "member+tool:studio"]
    ] },
    { id: "money", name: "Money", line: "One ledger, split by brand", rows: [
      ["Campaign Deal Graph", "/admin/campaign.html", "Every deal term in one record", "owner"]
    ] },
    { id: "growth", name: "Growth", line: "What brings clients in", rows: [
      ["Pylon newsletter", "#pylon-newsletter", "The Off-Season Signal's confirmed list", "owner"],
      ["Campaign intake", "/intake.html", "The 31-question front door", "owner"],
      ["Athlete intake", "/athlete-intake.html", "Consent first, with the guardian gate", "owner"]
    ] },
    { id: "agents", name: "Agents", line: "Your AI staff and their rules", rows: [
      ["All agents", "#agents", "Every agent, its rules, its last run", "owner"],
      ["TOJ Agents", "/admin/agents.html", "Roles and client scope", "owner"],
      ["Hooks Agents", "/admin/hooks-agents.html", "Coached by Hooks", "owner"],
      ["Studio Kits agents", "/admin/studio-agents.html", "Build and refresh kits", "owner"]
    ] },
    { id: "settings", name: "Settings", line: "People, roles and tools", rows: [
      ["The team", "#team", "People and roles", "any"],
      ["Invite someone", "#invite", "Add a teammate", "owner"],
      ["Tools", "#tools", "Everything your role can open", "any"]
    ] }
  ];

  function allowed(who, t) {
    if (who === "any") return true;
    if (who === "owner") return t.isOwner();
    if (who === "member") return t.atLeast("member");
    var m = /^(member\+)?tool:([a-z_-]+)$/.exec(who);
    if (!m) return false;
    return (!m[1] || t.atLeast("member")) && t.hasTool(m[2]);
  }
  function visible(t) {
    return ROOMS.map(function (r) {
      return { id: r.id, name: r.name, line: r.line, rows: r.rows.filter(function (x) { return allowed(x[3], t); }) };
    }).filter(function (r) { return r.rows.length > 0; });
  }

  if (typeof module !== "undefined" && module.exports) { module.exports = { ROOMS: ROOMS, allowed: allowed, visible: visible }; return; }

  var T = function () { return window.TOJ; };
  function row(t, x) {
    var ext = x[1].charAt(0) === "/";
    return '<a class="li" href="' + t.h(x[1]) + '"' + (ext ? ' target="_blank" rel="noopener"' : "") + '><div class="grow"><div class="name" style="font-size:15.5px">' + t.h(x[0]) + '</div><div class="sub">' + t.h(x[2] + (ext ? " · opens the admin site" : "")) + "</div></div>" + t.I.chev + "</a>";
  }

  async function rooms() {
    var t = T(), list = visible(t);
    t.show("today", '<div class="screen"><div>' + t.backBtn("#today", "Today") + '<h1 class="title">Rooms</h1><p class="lede">Today is the front door. Six rooms hold everything else, and Settings sits behind them.</p></div>' +
      '<div class="list">' + list.map(function (r) {
        return '<a class="li" href="#room/' + r.id + '"><div class="grow"><div class="name" style="font-size:16px">' + t.h(r.name) + '</div><div class="sub">' + t.h(r.line + " · " + r.rows.length + (r.rows.length === 1 ? " place" : " places")) + "</div></div>" + t.I.chev + "</a>";
      }).join("") + "</div></div>");
  }

  async function room(id) {
    var t = T(), r = visible(t).filter(function (x) { return x.id === id; })[0];
    if (!r) return t.go("#rooms");
    t.show("today", '<div class="screen"><div>' + t.backBtn("#rooms", "Rooms") + '<h1 class="title">' + t.h(r.name) + '</h1><p class="lede">' + t.h(r.line) + "</p></div>" +
      '<div class="list">' + r.rows.map(function (x) { return row(t, x); }).join("") + "</div></div>");
  }

  window.TOJRooms = { visible: function () { return visible(T()); } };
  window.TOJScreens = Object.assign(window.TOJScreens || {}, { rooms: rooms, room: room });
})();
