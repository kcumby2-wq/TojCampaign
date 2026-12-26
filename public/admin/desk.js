// The Studio's bar on the rest of the admin (the pages that use desk.css).
// <header id="bar" data-on="agents"></header> says which tab is lit; leave
// data-on out when the page belongs to none of them. Load studio-bar.js first.
(function () {
  "use strict";
  var bar = document.getElementById("bar"); if (!bar || !window.StudioBar) return;
  function out() { fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).then(function () { location.href = "/admin/agents.html"; }, function () { location.reload(); }); }
  window.StudioBar.draw(bar, { on: bar.getAttribute("data-on") || "", rooms: true, out: out });
  fetch("/api/studio-home", { credentials: "same-origin" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
    if (d) window.StudioBar.counts({ rate: d.to_rate, rooms: d.rooms.reduce(function (n, r) { return n + r.films + r.requests; }, 0), agents: d.needs_you });
  }).catch(function () {});
})();
