/* Kyron's Action Queue in the TOJ app: the copy the Chief of Staff runs keep
 * (the API is routes/cos-queue.js, migration 047). Owner only. Registers
 * screens for app.js's router:
 *
 *   #queue                 fires, the top 5 decisions, the keys hour, the
 *                          Friday batch, parked items
 *   #queue-item/<ASK-n>    one item: Yes, No, Park, Change, Done or Back
 *
 * and TOJQueue.todayParts(), the Action Queue card on Today.
 *
 * A tap records a decision; the next Chief of Staff run carries it into the
 * Action Queue. An item that sends, spends, merges, deletes or touches
 * consent still needs "yes ASK-n" in chat.
 */
(function () {
  "use strict";
  var T = function () { return window.TOJ; };
  var h = function (s) { return T().h(s); };

  var MSG = {
    not_authenticated: "Please sign in.",
    staff_only: "The Action Queue is for Kyron only.",
    queue_not_set_up: "The queue isn't set up on the server yet (migration 047).",
    supabase_unavailable: "The server can't reach its database right now.",
    not_found: "That item isn't in the queue.",
    item_closed: "This item is already closed.",
    not_parked: "This item isn't parked.",
    note_required: "Say what to change.",
    note_too_long: "Keep it to 600 characters.",
    invalid_until: "Pick a date after today and within 90 days.",
    tap_in_flight: "Another tap on this item just came in. Look again.",
    nothing_to_withdraw: "There's no answer to take back.",
    already_taken: "A run already carried that answer over.",
  };
  function say(e) {
    var code = e && e.data && e.data.error;
    return (code && MSG[code]) || (e && e.message) || "Something went wrong.";
  }
  function denied(e) { return e && (e.status === 401 || e.status === 403); }
  var RUN = { night: "the night shift", morning: "the morning brief", evening: "the evening run", friday: "the Friday review", chat: "a chat with Claude" };
  var SAID = { yes: "Yes", no: "No", park: "Park", back: "Back in the queue", done: "Done", change: "Change" };
  function badge(text, kind) { return '<span class="badge' + (kind ? " " + kind : "") + '">' + h(text) + "</span>"; }
  function shortDate(d) {
    if (!d) return "";
    var p = String(d).slice(0, 10).split("-").map(Number);
    return new Date(Date.UTC(p[0], p[1] - 1, p[2])).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
  }
  function ymd(offset) {
    var d = new Date();
    d.setDate(d.getDate() + offset);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function tapWords(p) {
    if (!p) return "";
    return SAID[p.decision] + (p.decision === "park" && p.until ? " until " + shortDate(p.until) : "");
  }

  // One row in a list.
  function row(x) {
    var sub = [x.area, x.due ? "Due " + shortDate(x.due) : null, x.money, x.status === "held" && x.held_until ? "Parked until " + shortDate(x.held_until) : null].filter(Boolean).join(" · ");
    var mark = x.pending ? badge("You: " + tapWords(x.pending), "gold")
      : x.status === "approved" && x.chat_yes ? badge("Needs your chat yes", "warn")
      : x.sort === "fire" && x.status !== "held" ? badge("Fire", "bad") : "";
    return '<a class="li" href="#queue-item/' + h(x.ask) + '"><div class="grow"><div class="name" style="font-size:15px">' + h(x.ask) + " · " + h(x.title) + '</div><div class="sub">' + h(sub) + "</div></div>" + mark + T().I.chev + "</a>";
  }
  function section(title, items, empty, lead) {
    if (!items.length && !empty) return "";
    return '<section class="sec"><h2 class="sec-h">' + h(title) + (items.length ? " · " + items.length : "") + "</h2>" +
      (lead ? '<p class="sub" style="margin:0">' + h(lead) + "</p>" : "") +
      (items.length ? '<div class="list">' + items.map(row).join("") + "</div>" : '<p class="empty">' + h(empty) + "</p>") + "</section>";
  }
  function folded(title, items) {
    if (!items.length) return "";
    return '<details class="sec"><summary class="sub" style="cursor:pointer;min-height:32px;display:flex;align-items:center">' + h(title) + " (" + items.length + ')</summary><div class="list" style="margin-top:8px">' + items.map(row).join("") + "</div></details>";
  }
  function fullLink(url) {
    return url ? '<a class="btn ghost block" href="' + h(url) + '" target="_blank" rel="noopener noreferrer">Open the full Action Queue in Claude' + T().I.out + "</a>" : "";
  }

  // ── The queue ──────────────────────────────────────────────────────────
  async function queue() {
    var t = T();
    t.show("today", '<div class="screen">' + t.backBtn("#today", "Today") + '<h1 class="title">Action Queue</h1><div class="spin"></div></div>');
    var d;
    try { d = await t.api("/api/cos-queue"); }
    catch (e) {
      if (e.stale) throw e;
      return t.show("today", '<div class="screen">' + t.backBtn("#today", "Today") + '<h1 class="title">Action Queue</h1><p class="body err">' + h(denied(e) ? MSG.staff_only : say(e)) + "</p></div>");
    }
    if (!d.set_up) {
      return t.show("today", '<div class="screen">' + t.backBtn("#today", "Today") + '<h1 class="title">Action Queue</h1><p class="body">' + h(MSG.queue_not_set_up) + "</p>" + fullLink(d.full_url) + "</div>");
    }
    var g = d.groups, c = d.counts;
    var copied = d.synced_at ? "Copied " + t.ago(d.synced_at) + (d.synced_by && RUN[d.synced_by] ? " by " + RUN[d.synced_by] : "") + "." : "Not copied yet.";
    var lede = "Your Chief of Staff's queue. " + copied + (c.pending ? " " + c.pending + (c.pending === 1 ? " answer waits" : " answers wait") + " for the next run." : "");
    var nothing = !c.fires && !c.decisions && !c.keys && !c.batch;
    t.show("today",
      '<div class="screen">' + t.backBtn("#today", "Today") +
      '<div class="head"><div><h1 class="title">Action Queue</h1><p class="lede">' + h(lede) + "</p></div></div>" +
      (d.stale ? '<div class="card tight"><p class="body" style="margin:0">This copy is more than a day old. The Action Queue in Claude has the latest.</p></div>' : "") +
      (nothing ? '<p class="empty">Nothing waiting on you.</p>' : "") +
      section("Fires", g.fires, "", "Sites down, money stuck, takedowns and safety notes.") +
      section("Decisions", g.decisions, "", g.more.length ? "The top " + g.decisions.length + ", ranked." : "") +
      folded("More decisions", g.more) +
      section("Keys hour", g.keys, "", "Only you can do these: billing, keys, account settings. Tap Done when it's done.") +
      section("Friday batch", g.batch, "", "Merges, listings, posts and drafts to approve together.") +
      folded("Parked", g.parked) +
      folded("For your information", g.fyi) +
      '<section class="sec">' + fullLink(d.full_url) + "</section>" +
      "</div>");
  }

  // ── One item ───────────────────────────────────────────────────────────
  async function item(ask) {
    var t = T();
    t.show(null, '<div class="screen">' + t.backBtn("#queue", "Action Queue") + '<div class="spin"></div></div>');
    var d;
    try { d = await t.api("/api/cos-queue/" + encodeURIComponent(ask)); }
    catch (e) {
      if (e.stale) throw e;
      return t.show(null, '<div class="screen">' + t.backBtn("#queue", "Action Queue") + '<p class="body err">' + h(denied(e) ? MSG.staff_only : say(e)) + "</p></div>");
    }
    var x = d.item, p = x.pending;
    var facts = [
      ["Why it matters", x.detail],
      ["What happens on a yes", x.action],
      ["Area", [x.area, x.kind].filter(Boolean).join(" · ")],
      ["Due", x.due ? shortDate(x.due) : null],
      ["Money", x.money],
      ["Can it be undone", x.undoable == null ? null : x.undoable ? "Yes" : "No"],
      ["Involves a minor", x.minor ? "Yes. Details stay in the Action Queue, by ID only." : null],
      ["Parked until", x.status === "held" && x.held_until ? shortDate(x.held_until) : null],
      ["Note", x.note],
    ].filter(function (f) { return f[1]; }).map(function (f) {
      return '<div class="li" style="cursor:default"><div class="grow"><div class="sub">' + h(f[0]) + '</div><div class="name" style="font-size:15px;white-space:pre-wrap">' + h(f[1]) + "</div></div></div>";
    }).join("");
    var source = x.source_url ? '<a class="btn small soft" href="' + h(x.source_url) + '" target="_blank" rel="noopener noreferrer">Open the source' + t.I.out + "</a>" : "";

    var answer = "";
    if (p) {
      answer = '<section class="card"><h2 class="sec-h">Your answer</h2><p class="body" style="margin:0"><b style="color:var(--ink)">' + h(tapWords(p)) + "</b>" + (p.note ? ": " + h(p.note) : "") + " · " + h(t.ago(p.decided_at)) + '</p><p class="sub" style="margin:0">The next Chief of Staff run carries it into the Action Queue.</p>' +
        '<div class="btn-row"><button type="button" class="btn small soft" id="qWithdraw">Take it back</button></div></section>';
    }
    var chatLine = x.chat_yes ? '<p class="sub" style="margin:0">This one sends, spends, merges, deletes or touches consent. A tap here records your decision; also reply <b>yes ' + h(x.ask) + "</b> in chat so it happens.</p>" : "";
    var buttons = "";
    if (d.open) {
      var keys = x.sort === "keys";
      var held = x.status === "held";
      buttons = '<section class="card"><h2 class="sec-h">' + (p ? "Change your answer" : "Your answer") + "</h2>" + chatLine +
        '<div class="btn-row">' +
        (keys ? '<button type="button" class="btn" data-d="done">Done</button>' : '<button type="button" class="btn" data-d="yes">Yes</button>') +
        '<button type="button" class="btn soft" data-d="no">No</button>' +
        (held ? '<button type="button" class="btn soft" data-d="back">Back in the queue</button>' : "") +
        "</div>" +
        '<div class="field" style="margin-top:6px"><label class="label" for="qUntil">Park until</label><div class="btn-row"><input class="input" type="date" id="qUntil" value="' + h(ymd(7)) + '" min="' + h(ymd(1)) + '" max="' + h(ymd(90)) + '"><button type="button" class="btn soft" data-d="park">Park</button></div></div>' +
        '<div class="field" style="margin-top:6px"><label class="label" for="qNote">Change it, or add a note <small>(600 characters)</small></label><textarea class="textarea" id="qNote" maxlength="600" placeholder="What to change, or why"></textarea><div class="btn-row"><button type="button" class="btn soft" data-d="change">Send the change</button></div></div>' +
        '<p class="sub" id="qMsg" role="status" style="margin:0"></p></section>';
    }
    var history = (d.taps || []).filter(function (r) { return r.taken_at || r.withdrawn; }).map(function (r) {
      return '<div class="li" style="cursor:default"><div class="grow"><div class="name" style="font-size:14px">' + h(tapWords(r)) + (r.note ? ": " + h(r.note) : "") + '</div><div class="sub">' + h(r.withdrawn ? "Taken back" : (r.taken_result || "Carried over") + " · " + t.ago(r.taken_at)) + "</div></div></div>";
    }).join("");

    t.show(null,
      '<div class="screen">' + t.backBtn("#queue", "Action Queue") +
      '<div class="head"><div><p class="kicker">' + h(x.ask + (x.created_at ? " · " + t.ago(x.created_at) : "")) + '</p><h1 class="title sm">' + h(x.title) + "</h1></div>" + (x.sort === "fire" && x.status !== "held" ? badge("Fire", "bad") : "") + "</div>" +
      (facts ? '<section class="card"><div class="list">' + facts + "</div>" + (source ? '<div class="btn-row">' + source + "</div>" : "") + "</section>" : "") +
      answer + (d.open ? buttons : '<p class="empty">This item is closed (' + h(x.status) + ").</p>") +
      (history ? '<section class="sec"><h2 class="sec-h">Earlier answers</h2><div class="list">' + history + "</div></section>" : "") +
      '<section class="sec">' + fullLink(d.full_url) + "</section>" +
      "</div>");

    function msg(text) { var el = document.getElementById("qMsg"); if (el) el.innerHTML = '<span class="err">' + h(text) + "</span>"; }
    Array.prototype.forEach.call(document.querySelectorAll("[data-d]"), function (btn) {
      btn.addEventListener("click", function () {
        var decision = btn.getAttribute("data-d");
        var body = { decision: decision };
        var note = (document.getElementById("qNote") || {}).value || "";
        if (note.trim()) body.note = note;
        if (decision === "change" && !note.trim()) return msg(MSG.note_required);
        if (decision === "park") body.until = (document.getElementById("qUntil") || {}).value || "";
        btn.disabled = true;
        T().post("/api/cos-queue/" + encodeURIComponent(x.ask) + "/decision", body)
          .then(function (r) {
            T().toast(r.needs_chat_yes ? "Recorded. Also reply 'yes " + x.ask + "' in chat." : "Recorded. The next run carries it over.");
            item(x.ask);
          })
          .catch(function (e) { btn.disabled = false; msg(say(e)); });
      });
    });
    var w = document.getElementById("qWithdraw");
    if (w) w.addEventListener("click", function () {
      w.disabled = true;
      T().post("/api/cos-queue/" + encodeURIComponent(x.ask) + "/withdraw", {})
        .then(function () { T().toast("Taken back."); item(x.ask); })
        .catch(function (e) { w.disabled = false; T().toast(say(e)); });
    });
  }

  // ── Today ──────────────────────────────────────────────────────────────
  // The Action Queue card at the top of Needs you, and its count for the
  // app's badge: fires and the top decisions.
  async function todayParts() {
    var t = T(), d;
    try { d = await t.api("/api/cos-queue"); }
    catch (e) { if (e.stale) throw e; return null; }
    if (!d || !d.set_up) return null;
    var c = d.counts, top = d.groups.decisions.length;
    var count = c.fires + top;
    if (!count && !c.keys) return { needs: "", count: 0 };
    var words = [c.fires ? c.fires + (c.fires === 1 ? " fire" : " fires") : null, top ? top + (top === 1 ? " decision" : " decisions") : null, c.keys ? c.keys + " in the keys hour" : null].filter(Boolean).join(" · ");
    var needs = '<article class="card"><div class="row"><div class="ico">' + t.I.layers + '</div><div class="grow"><div class="name">Action Queue</div><div class="sub">' + h(words) + "</div></div>" +
      (c.fires ? badge("Fire", "bad") : badge("Review", "gold")) + '</div><div class="btn-row"><a class="btn" href="#queue">Open the queue</a></div></article>';
    return { needs: needs, count: count };
  }

  window.TOJQueue = { todayParts: todayParts };
  window.TOJScreens = Object.assign(window.TOJScreens || {}, { queue: queue, "queue-item": item });
})();
