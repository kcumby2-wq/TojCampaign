// /business.html — the short request form. Saves to the Intake CRM as TOJ's
// own business request (POST /api/onboarding) and says so only once it has.
(function () {
  "use strict";
  var form = document.querySelector("form[data-business]");
  if (!form) return;
  var err = form.querySelector("[data-err]"), btn = form.querySelector("button[type=submit]");
  // The app can take a few seconds to wake up; ask it to now.
  try { fetch("/api/health", { credentials: "omit", cache: "no-store" }).catch(function () {}); } catch (e) {}
  var v = function (n) { return String(form.elements[n].value || "").trim(); };
  var NEED = [["contact_name", "your name"], ["business_name", "your business name"], ["email", "an email we can reach"], ["industry", "what kind of business it is"], ["leak", "what slips the most"]];
  function problem() {
    for (var i = 0; i < NEED.length; i++) if (!v(NEED[i][0])) return [NEED[i][0], "Please add " + NEED[i][1] + "."];
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v("email"))) return ["email", "Please check that email address."];
    if (!form.elements.agree.checked) return ["agree", "Please check the box so we can write back."];
    return null;
  }
  var sending = false;
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (sending) return;
    var p = problem();
    err.textContent = p ? p[1] : "";
    if (p) { form.elements[p[0]].focus(); return; }
    if (v("company")) return; // only a bot fills this
    sending = true; btn.disabled = true; btn.textContent = "Sending…";
    var utm = {};
    new URLSearchParams(location.search).forEach(function (val, k) { if (/^utm_/.test(k)) utm[k] = val.slice(0, 80); });
    fetch("/api/onboarding", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        audience: "business", branch: "trail-of-joy", intake_version: "business-v1", source: "/business.html",
        subject_name: v("business_name"), contact_email: v("email"), contact_phone: v("phone") || null,
        payload: Object.assign({
          contact_name: v("contact_name"), business_name: v("business_name"), industry: v("industry"), team_size: v("team_size"),
          what_slips: v("leak"), last_time: v("last_time"), software: v("software"), privacy_agreed_at: new Date().toISOString(),
        }, utm),
      }),
    }).then(function (r) { return r.json(); }).then(function (out) {
      if (!out || !out.ok) throw new Error("not_saved");
      if (window.tojCount) window.tojCount("intake_sent");
      var slot = document.querySelector("[data-slot]");
      slot.innerHTML = '<div class="done" tabindex="-1"><h3>Got it.</h3><p>Kyron reads it and writes back to set up a call. Before then, see if you can find last month\'s calls, quotes or renewals. That\'s what we\'ll count first.</p></div>';
      slot.firstChild.focus();
    }).catch(function () {
      sending = false; btn.disabled = false; btn.textContent = "Send it to Kyron";
      err.textContent = "That didn't save. Your answers are still here, so try again, or email hello@tojcampaign.com.";
    });
  });
})();
