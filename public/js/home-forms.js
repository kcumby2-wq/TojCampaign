// The weekly letter and "3 free ideas" forms. Both save to TOJ's database and
// only say so once it has.
(function () {
  "use strict";
  var LATER = "That didn't save. Please try again, or email hello@tojcampaign.com.";
  function post(url, body) {
    return fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); })
      .then(function (out) { if (!out || !out.ok) throw new Error((out && out.error) || "not_saved"); return out; });
  }
  function why(e) { return /invalid_email/.test(e && e.message) ? "Please check that email address." : LATER; }

  document.querySelectorAll("form[data-letter]").forEach(function (form) {
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var btn = form.querySelector("button"), note = form.querySelector(".note");
      var err = document.querySelector("[data-letter-err]") || note;
      btn.disabled = true;
      if (err !== note && err) err.textContent = "";
      post("/api/waitlist", { email: form.email.value.trim(), vertical: "unknown", source: "letter " + location.pathname })
        .then(function () {
          form.email.value = "";
          var ok = document.getElementById("ok");
          if (ok) ok.classList.add("show");
          else if (note) note.textContent = "You're on the list. The next letter comes from hello@tojcampaign.com.";
        })
        .catch(function (x) { if (err) err.textContent = why(x); })
        .then(function () { btn.disabled = false; });
    });
  });

  var ideas = document.querySelector("form[data-ideas]");
  if (ideas) ideas.addEventListener("submit", function (e) {
    e.preventDefault();
    var btn = ideas.querySelector("button"), err = ideas.querySelector("[data-err]");
    btn.disabled = true; err.textContent = "";
    post("/api/onboarding", {
      audience: "business", branch: "trail-of-joy", intake_version: "ideas-v1", source: "/#ideas",
      contact_email: ideas.email.value.trim(), payload: { what_they_are_building: ideas.idea.value.trim() },
    }).then(function () {
      ideas.style.display = "none";
      document.getElementById("ideas-ok").style.display = "block";
      if (window.tojCount) window.tojCount("intake_sent");
    }).catch(function (x) { err.textContent = why(x); btn.disabled = false; });
  });
})();
