// Visitor counting (Vercel Web Analytics): page views, plus "an intake was
// started" and "an intake was sent". No cookies and nothing about who. It's
// loaded on the public marketing pages only, never on a page whose link holds
// a private token (consent, parent approval, films, client portal), and it
// stays off for anyone whose browser sends Global Privacy Control.
(function () {
  "use strict";
  var host = location.hostname;
  var live = host === "www.tojcampaign.com" || host === "tojcampaign.com";
  window.tojCount = function () {};
  if (!live || navigator.globalPrivacyControl === true) return;

  window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
  // Keep where a visit came from (utm_*); drop everything else in the address.
  window.va("beforeSend", function (event) {
    try {
      var u = new URL(event.url), keep = new URLSearchParams();
      u.searchParams.forEach(function (v, k) { if (/^utm_/.test(k)) keep.set(k, v.slice(0, 80)); });
      u.search = keep.toString(); u.hash = "";
      return { type: event.type, url: u.toString() };
    } catch (e) { return event; }
  });
  window.tojCount = function (name) {
    try { window.va("event", { name: name, data: { page: location.pathname } }); } catch (e) {}
  };
  var s = document.createElement("script");
  s.defer = true;
  s.src = "/_vercel/insights/script.js";
  document.head.appendChild(s);

  // The first answer typed or picked on an intake page.
  if (document.documentElement.hasAttribute("data-intake")) {
    var started = false;
    var start = function (e) {
      if (started || !e.target || !e.target.closest("input, textarea, select, button")) return;
      if (e.type === "click" && !e.target.closest("[data-value], .chip, .opt, .option")) return;
      started = true;
      window.tojCount("intake_started");
    };
    document.addEventListener("input", start, true);
    document.addEventListener("change", start, true);
    document.addEventListener("click", start, true);
  }
})();
