/* Kyron's Action Queue in the TOJ app: the copy the Chief of Staff runs keep
 * (the API is routes/cos-queue.js, migrations 047 and 049). Owner only.
 * Registers screens for app.js's router:
 *
 *   #queue                 fires, the top 5 decisions, the keys hour, the
 *                          Friday batch (answered in one tap), parked items
 *   #queue-item/<ASK-n>    one item: Claude's pick, Yes, No, Park, Change,
 *                          Done or Back, the chat yes, and its history
 *
 * and TOJQueue.todayParts(), the Action Queue card on Today.
 *
 * A tap records a decision; the next Chief of Staff run carries it into the
 * Action Queue. An item that sends, spends, merges, deletes or touches
 * consent still needs "yes ASK-n" in chat: its button opens Claude with that
 * filled in, and Kyron sends it himself. Only Kyron's answers count: anyone
 * else on the staff list sees the queue without the buttons.
 */
(function () {
  "use strict";
  var T = function () { return window.TOJ; };
  var h = function (s) { return T().h(s); };

  var MSG = {
    not_authenticated: "Please sign in.",
    staff_only: "The Action Queue is for Kyron only.",
    decider_only: "Only Kyron's answers count here.",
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
    no_pick: "Claude hasn't made a pick on this one.",
  };
  function say(e) {
    var code = e && e.data && e.data.error;
    return (code && MSG[code]) || (e && e.message) || "Something went wrong.";
  }
  function denied(e) { return e && (e.status === 401 || (e.status === 403 && !(e.data && e.data.error === "decider_only"))); }
  var RUN = { night: "the night shift", morning: "the morning brief", answers: "the answer run", evening: "the evening run", friday: "the Friday review", chat: "a chat with Claude" };
  var SAID = { yes: "Yes", no: "No", park: "Park", back: "Back in the queue", done: "Done", change: "Change" };
  var SORT = { fire: "Fires", decision: "Decisions", batch: "the Friday batch", keys: "the keys hour", fyi: "FYI" };
  var STATUS = { waiting: "waiting", approved: "approved", held: "parked", done: "done", declined: "declined", failed: "failed" };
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
  // "the answer run at 12:23 PM", or "the morning brief Mon 7:35 AM".
  function runWords(n) {
    if (!n) return "the next run";
    var d = new Date(n.at), now = new Date();
    var time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    var same = d.toDateString() === now.toDateString();
    return (RUN[n.run] || "the next run") + (same ? " at " + time : " " + d.toLocaleDateString("en-US", { weekday: "short" }) + " " + time);
  }
  // What the flags say, worst first.
  function flagWords(x) {
    var f = x.flags || [];
    if (f.indexOf("overdue") >= 0) return ["Past due", "bad"];
    if (f.indexOf("late") >= 0) return ["Late", "bad"];
    if (f.indexOf("approved_long") >= 0) return ["Approved " + x.days + " days ago", "warn"];
    if (f.indexOf("waiting_long") >= 0) return ["Waiting " + x.days + " days", "warn"];
    if (f.indexOf("no_owner") >= 0) return ["Nobody on it", "warn"];
    return null;
  }
  function onIt(x) {
    if (x.status !== "approved") return null;
    if (!x.owner) return "Nobody on it yet";
    return x.owner + (x.eta ? ", by " + shortDate(x.eta) : "");
  }

  // "yes ASK-n" in Claude: copied, and a new chat opened with it filled in.
  // Kyron sends it himself, so the chat yes stays his.
  function sayYes(x) {
    var words = "yes " + x.ask;
    try { if (navigator.clipboard) navigator.clipboard.writeText(words).catch(function () {}); } catch (e) { /* no clipboard: the link still fills it in */ }
    window.open(x.chat_url || "https://claude.ai/new?q=" + encodeURIComponent(words), "_blank", "noopener");
    T().toast("Copied “" + words + "”. Send it in Claude; paste it if it isn't filled in.");
  }

  // One row in a list.
  function row(x) {
    var sub = [x.area, x.due ? "Due " + shortDate(x.due) : null, x.money, onIt(x), x.status === "held" && x.held_until ? "Parked until " + shortDate(x.held_until) : null].filter(Boolean).join(" · ");
    var fw = flagWords(x);
    var mark = x.pending ? badge("You: " + tapWords(x.pending), "gold")
      : x.status === "approved" && x.chat_yes ? badge("Needs your chat yes", "warn")
      : x.sort === "fire" && x.status !== "held" ? badge("Fire", "bad")
      : fw ? badge(fw[0], fw[1])
      : x.pick && x.status === "waiting" ? badge("Claude's pick", "")
      : "";
    return '<a class="li" href="#queue-item/' + h(x.ask) + '"><div class="grow"><div class="name" style="font-size:15px">' + h(x.ask) + " · " + h(x.title) + '</div><div class="sub">' + h(sub) + "</div></div>" + mark + T().I.chev + "</a>";
  }
  function section(title, items, empty, lead, extra) {
    if (!items.length && !empty) return "";
    return '<section class="sec"><h2 class="sec-h">' + h(title) + (items.length ? " · " + items.length : "") + "</h2>" +
      (lead ? '<p class="sub" style="margin:0">' + h(lead) + "</p>" : "") + (extra || "") +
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
    var lede = "Your Chief of Staff's queue. " + copied + (c.pending ? " " + c.pending + (c.pending === 1 ? " answer waits" : " answers wait") + " for " + runWords(d.next_run) + "." : "");
    var nothing = !c.fires && !c.decisions && !c.keys && !c.batch;
    // The Friday batch in one tap: the open items nobody has answered yet.
    var batchOpen = g.batch.filter(function (x) { return !x.pending && x.status === "waiting"; });
    var batchBtns = d.can_decide && batchOpen.length > 1 ? '<div class="btn-row" id="qBatch"><button type="button" class="btn small" data-b="yes">Approve all ' + batchOpen.length + '</button><button type="button" class="btn small soft" data-b="park">Park all a week</button></div><p class="sub" id="qBatchMsg" role="status" style="margin:0"></p>' : "";
    t.show("today",
      '<div class="screen">' + t.backBtn("#today", "Today") +
      '<div class="head"><div><h1 class="title">Action Queue</h1><p class="lede">' + h(lede) + "</p></div></div>" +
      (d.stale ? '<div class="card tight"><p class="body" style="margin:0">This copy is more than a day old. The Action Queue in Claude has the latest.</p></div>' : "") +
      (c.stuck ? '<div class="card tight"><p class="body" style="margin:0">' + h(c.stuck + (c.stuck === 1 ? " item you approved is" : " items you approved are") + " late or a week old and not done. They're marked below.") + "</p></div>" : "") +
      (!d.can_decide ? '<div class="card tight"><p class="body" style="margin:0">' + h(MSG.decider_only) + " You can read the queue; the buttons are Kyron's.</p></div>" : "") +
      (nothing ? '<p class="empty">Nothing waiting on you.</p>' : "") +
      section("Fires", g.fires, "", "Sites down, money stuck, takedowns and safety notes.") +
      section("Decisions", g.decisions, "", g.more.length ? "The top " + g.decisions.length + ", ranked." : "") +
      folded("More decisions", g.more) +
      section("Keys hour", g.keys, "", "Only you can do these: billing, keys, account settings. Tap Done when it's done.") +
      section("Friday batch", g.batch, "", "Merges, listings, posts and drafts to approve together.", batchBtns) +
      folded("Parked", g.parked) +
      folded("For your information", g.fyi) +
      '<section class="sec">' + fullLink(d.full_url) + "</section>" +
      "</div>");

    var box = document.getElementById("qBatch");
    if (box) {
      // Two taps: the first says what it will do, the second does it.
      var armed = null;
      Array.prototype.forEach.call(box.querySelectorAll("[data-b]"), function (btn) {
        btn.addEventListener("click", function () {
          var decision = btn.getAttribute("data-b");
          var note = document.getElementById("qBatchMsg");
          if (armed !== decision) {
            armed = decision;
            note.textContent = (decision === "yes" ? "Tap again to approve " : "Tap again to park for a week ") + batchOpen.map(function (x) { return x.ask; }).join(", ") + ".";
            return;
          }
          btn.disabled = true;
          var body = { asks: batchOpen.map(function (x) { return x.ask; }), decision: decision };
          if (decision === "park") body.until = ymd(7);
          T().post("/api/cos-queue/batch", body)
            .then(function (r) {
              var chat = (r.results || []).filter(function (x) { return x.needs_chat_yes; }).length;
              T().toast(r.saved + (r.saved === 1 ? " answer" : " answers") + " recorded for " + runWords(r.next_run) + "." + (chat ? " " + chat + (chat === 1 ? " also needs" : " also need") + " your chat yes." : ""));
              queue();
            })
            .catch(function (e) { btn.disabled = false; note.textContent = say(e); });
        });
      });
    }
  }

  // ── One item ───────────────────────────────────────────────────────────
  function historyWords(e) {
    var by = e.by && RUN[e.by] ? " (" + RUN[e.by] + ")" : "";
    if (e.what === "added") return "Added to the queue" + by;
    if (e.what === "status") return "Now " + (STATUS[e.to] || e.to) + by;
    if (e.what === "sort") return "Moved to " + (SORT[e.to] || e.to) + by;
    if (e.what === "due") return (e.to ? "Due " + shortDate(e.to) : "No due date") + by;
    if (e.what === "owner") return (e.to ? "On it: " + e.to : "Nobody on it") + by;
    if (e.what === "eta") return (e.to ? "Expected by " + shortDate(e.to) : "No date set") + by;
    if (e.what === "pick") return (e.to ? "Claude's pick: " + e.to : "Claude's pick cleared") + by;
    return e.what + by;
  }
  function timeline(d) {
    var rows = (d.history || []).map(function (e) { return { at: e.at, text: historyWords(e) }; });
    (d.taps || []).forEach(function (r) {
      rows.push({ at: r.decided_at, text: "You: " + tapWords(r) + (r.note ? ": " + r.note : "") });
      if (r.withdrawn) rows.push({ at: r.decided_at, text: "You took it back" });
      else if (r.taken_at) rows.push({ at: r.taken_at, text: r.taken_result || "Carried into the Action Queue" });
    });
    rows.sort(function (a, b) { return String(a.at) < String(b.at) ? -1 : String(a.at) > String(b.at) ? 1 : 0; });
    return rows;
  }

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
    var fw = flagWords(x);
    var facts = [
      ["Why it matters", x.detail],
      ["What happens on a yes", x.action],
      ["Area", [x.area, x.kind].filter(Boolean).join(" · ")],
      ["Due", x.due ? shortDate(x.due) : null],
      ["Who's on it", x.status === "approved" ? (x.owner || "Nobody yet. The next run should name someone.") : null],
      ["Expected by", x.status === "approved" && x.eta ? shortDate(x.eta) : null],
      ["Money", x.money],
      ["Can it be undone", x.undoable == null ? null : x.undoable ? "Yes" : "No"],
      ["Involves a minor", x.minor ? "Yes. Details stay in the Action Queue, by ID only." : null],
      ["Parked until", x.status === "held" && x.held_until ? shortDate(x.held_until) : null],
      ["Note", x.note],
    ].filter(function (f) { return f[1]; }).map(function (f) {
      return '<div class="li" style="cursor:default"><div class="grow"><div class="sub">' + h(f[0]) + '</div><div class="name" style="font-size:15px;white-space:pre-wrap">' + h(f[1]) + "</div></div></div>";
    }).join("");
    var source = x.source_url ? '<a class="btn small soft" href="' + h(x.source_url) + '" target="_blank" rel="noopener noreferrer">Open the source' + t.I.out + "</a>" : "";
    var since = x.days == null ? "" : x.status === "waiting" ? (x.days === 0 ? " since today" : x.days === 1 ? " a day" : " " + x.days + " days") : (x.days === 0 ? " today" : x.days === 1 ? " a day ago" : " " + x.days + " days ago");
    var kicker = x.ask + " · " + (STATUS[x.status] || x.status) + since;

    var answer = "";
    if (p) {
      answer = '<section class="card"><h2 class="sec-h">Your answer</h2><p class="body" style="margin:0"><b style="color:var(--ink)">' + h(tapWords(p)) + "</b>" + (p.note ? ": " + h(p.note) : "") + " · " + h(t.ago(p.decided_at)) + '</p><p class="sub" style="margin:0">' + h("Carried into the Action Queue by " + runWords(d.next_run) + ".") + "</p>" +
        (d.can_decide ? '<div class="btn-row"><button type="button" class="btn small soft" id="qWithdraw">Take it back</button></div>' : "") + "</section>";
    }
    // Claude's pick on a waiting decision: one tap to go with it.
    var pick = x.pick && d.open && x.status === "waiting" && !(p && p.note && p.note.indexOf("Claude's pick") >= 0)
      ? '<section class="card"><h2 class="sec-h">Claude\'s pick</h2><p class="body" style="margin:0">' + h(x.pick) + "</p>" +
        (d.can_decide ? '<div class="btn-row"><button type="button" class="btn" id="qPick">Go with this</button></div>' : "") + "</section>"
      : "";
    // The chat yes, for items under the hard rules once there's a yes.
    var wantsChat = x.chat_yes && d.open && (x.status === "approved" || (p && p.decision === "yes"));
    var chat = wantsChat && d.can_decide
      ? '<section class="card"><h2 class="sec-h">Your chat yes</h2><p class="sub" style="margin:0">This one sends, spends, merges, deletes or touches consent, so it happens only on your yes in chat. The button opens Claude with <b>yes ' + h(x.ask) + "</b> filled in; you press send.</p>" +
        '<div class="btn-row"><button type="button" class="btn" id="qChat">Say yes in Claude' + t.I.out + "</button></div></section>"
      : "";
    var chatLine = x.chat_yes && !wantsChat ? '<p class="sub" style="margin:0">This one sends, spends, merges, deletes or touches consent. A tap here records your decision; then the app gives you a button to say <b>yes ' + h(x.ask) + "</b> in Claude.</p>" : "";
    var buttons = "";
    if (d.open && d.can_decide) {
      var keys = x.sort === "keys";
      var held = x.status === "held";
      buttons = '<section class="card"><h2 class="sec-h">' + (p ? "Change your answer" : "Your answer") + "</h2>" + chatLine +
        '<div class="btn-row">' +
        (keys ? '<button type="button" class="btn" data-d="done">Done</button>' : '<button type="button" class="btn' + (x.pick && x.status === "waiting" ? " soft" : "") + '" data-d="yes">Yes</button>') +
        '<button type="button" class="btn soft" data-d="no">No</button>' +
        (held ? '<button type="button" class="btn soft" data-d="back">Back in the queue</button>' : "") +
        "</div>" +
        '<div class="field" style="margin-top:6px"><label class="label" for="qUntil">Park until</label><div class="btn-row"><input class="input" type="date" id="qUntil" value="' + h(ymd(7)) + '" min="' + h(ymd(1)) + '" max="' + h(ymd(90)) + '"><button type="button" class="btn soft" data-d="park">Park</button></div></div>' +
        '<div class="field" style="margin-top:6px"><label class="label" for="qNote">Change it, or add a note <small>(600 characters)</small></label><textarea class="textarea" id="qNote" maxlength="600" placeholder="What to change, or why"></textarea><div class="btn-row"><button type="button" class="btn soft" data-d="change">Send the change</button></div></div>' +
        '<p class="sub" id="qMsg" role="status" style="margin:0"></p></section>';
    } else if (d.open) {
      buttons = '<p class="empty">' + h(MSG.decider_only) + "</p>";
    }
    var tl = timeline(d);
    var history = tl.length ? '<details class="sec"' + (tl.length <= 4 ? " open" : "") + '><summary class="sub" style="cursor:pointer;min-height:32px;display:flex;align-items:center">History (' + tl.length + ')</summary><div class="list" style="margin-top:8px">' +
      tl.map(function (r) { return '<div class="li" style="cursor:default"><div class="grow"><div class="name" style="font-size:14px">' + h(r.text) + '</div><div class="sub">' + h(t.ago(r.at)) + "</div></div></div>"; }).join("") + "</div></details>" : "";

    t.show(null,
      '<div class="screen">' + t.backBtn("#queue", "Action Queue") +
      '<div class="head"><div><p class="kicker">' + h(kicker) + '</p><h1 class="title sm">' + h(x.title) + "</h1></div>" + (x.sort === "fire" && x.status !== "held" ? badge("Fire", "bad") : fw ? badge(fw[0], fw[1]) : "") + "</div>" +
      (facts ? '<section class="card"><div class="list">' + facts + "</div>" + (source ? '<div class="btn-row">' + source + "</div>" : "") + "</section>" : "") +
      chat + answer + pick + (d.open ? buttons : '<p class="empty">This item is closed (' + h(STATUS[x.status] || x.status) + ").</p>") +
      history +
      '<section class="sec">' + fullLink(d.full_url) + "</section>" +
      "</div>");

    function msg(text) { var el = document.getElementById("qMsg"); if (el) el.innerHTML = '<span class="err">' + h(text) + "</span>"; }
    function sent(r) {
      if (r.needs_chat_yes) T().toast("Recorded. Now say yes in Claude so it happens.");
      else T().toast("Recorded for " + runWords(r.next_run) + ".");
      item(x.ask);
    }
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
          .then(sent)
          .catch(function (e) { btn.disabled = false; msg(say(e)); });
      });
    });
    var pk = document.getElementById("qPick");
    if (pk) pk.addEventListener("click", function () {
      pk.disabled = true;
      T().post("/api/cos-queue/" + encodeURIComponent(x.ask) + "/decision", { pick: true })
        .then(sent)
        .catch(function (e) { pk.disabled = false; T().toast(say(e)); });
    });
    var ch = document.getElementById("qChat");
    if (ch) ch.addEventListener("click", function () { sayYes(x); });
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
    if (!count && !c.keys && !c.stuck) return { needs: "", count: 0 };
    var words = [c.fires ? c.fires + (c.fires === 1 ? " fire" : " fires") : null, top ? top + (top === 1 ? " decision" : " decisions") : null, c.keys ? c.keys + " in the keys hour" : null, c.stuck ? c.stuck + " approved and stuck" : null].filter(Boolean).join(" · ");
    var needs = '<article class="card"><div class="row"><div class="ico">' + t.I.layers + '</div><div class="grow"><div class="name">Action Queue</div><div class="sub">' + h(words) + "</div></div>" +
      (c.fires ? badge("Fire", "bad") : badge("Review", "gold")) + '</div><div class="btn-row"><a class="btn" href="#queue">Open the queue</a></div></article>';
    return { needs: needs, count: count };
  }

  window.TOJQueue = { todayParts: todayParts };
  window.TOJScreens = Object.assign(window.TOJScreens || {}, { queue: queue, "queue-item": item });
})();
