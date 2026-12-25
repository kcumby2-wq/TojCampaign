// The Creative Studio page's clip: an eight-second drawn play that works the
// way Review does in a room. Play it, jump to a note, answer it. It saves
// nothing and sends nothing.
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var route = $("route"), man = $("man"), ball = $("ball"), plant = $("plant"), seek = $("seek"), time = $("time"), play = $("play"), answer = $("answer");
  if (!route || !route.getTotalLength) return;
  var LEN = route.getTotalLength(), END = 8, t = 4, playing = false, last = 0, timer = null;
  var BREAK = 0.55; // how far along the route the plant is
  var still = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  route.style.strokeDasharray = LEN;

  // 0-4 the stem up to the plant, 4-6 the break at half speed, 6-7 the catch.
  function along(s) {
    if (s <= 4) return BREAK * Math.pow(s / 4, 1.25);
    if (s <= 7) return BREAK + (1 - BREAK) * ((s - 4) / 3);
    return 1;
  }
  function draw() {
    var f = along(t), p = route.getPointAtLength(LEN * f), end = route.getPointAtLength(LEN);
    route.style.strokeDashoffset = LEN * (1 - f);
    man.setAttribute("cx", p.x); man.setAttribute("cy", p.y);
    var b = Math.max(0, Math.min(1, (t - 4.6) / 2.4)), x = 236 + (end.x + 15 - 236) * b, y = 366 + (end.y - 366) * b - Math.sin(Math.PI * b) * 46;
    ball.setAttribute("transform", "translate(" + x + " " + y + ") rotate(" + (b < 1 ? -62 + b * 40 : -14) + ")");
    plant.setAttribute("opacity", Math.max(0, 1 - Math.abs(t - 4) / 0.7));
    seek.value = t; seek.style.setProperty("--at", (t / END) * 100 + "%");
    var label = "0:0" + Math.min(8, Math.floor(t + 0.001)); time.textContent = label; seek.setAttribute("aria-valuetext", label);
    [].forEach.call(document.querySelectorAll(".notes button"), function (n) { var a = +n.getAttribute("data-at"); n.classList.toggle("on", t >= a - 0.05 && t < a + 1.5); });
  }
  function icon() { $("play-i").setAttribute("d", playing ? "M6 4h4v16H6zM14 4h4v16h-4z" : "M6 4l14 8-14 8z"); play.setAttribute("aria-label", playing ? "Pause" : "Play"); }
  function stop() { playing = false; icon(); }
  function tick(now) {
    if (!playing) return;
    // A first frame can be stamped before the click, so never step back.
    t = Math.min(END, t + Math.max(0, Math.min(0.05, (now - last) / 1000)));
    last = now; draw();
    if (t >= END) return stop();
    requestAnimationFrame(tick);
  }
  function start() { if (t >= END - 0.02) t = 0; playing = true; icon(); last = performance.now(); requestAnimationFrame(tick); }
  function jump(s) { stop(); t = s; draw(); }

  play.addEventListener("click", function () { if (playing) stop(); else start(); });
  seek.addEventListener("input", function () { stop(); t = +seek.value; draw(); });
  document.querySelector(".notes").addEventListener("click", function (e) { var b = e.target.closest("button"); if (b) jump(+b.getAttribute("data-at")); });

  // The answer: the room's yes, then Kyron's. Same words as a real room.
  var first = answer.innerHTML;
  function say(text, done, again) {
    clearTimeout(timer); answer.textContent = "";
    var p = document.createElement("p"); p.textContent = text; if (done) p.className = "done"; answer.appendChild(p);
    if (!again) return;
    var b = document.createElement("button"); b.type = "button"; b.className = "btn"; b.textContent = again; b.setAttribute("data-a", "back"); answer.appendChild(b);
  }
  answer.addEventListener("click", function (e) {
    var b = e.target.closest("[data-a]"); if (!b) return; var a = b.getAttribute("data-a");
    if (a === "yes") { say("Approved. Now it waits for Kyron’s yes.", false, "Take it back"); timer = setTimeout(function () { say("Kyron said yes. Ready to post.", true, "Start over"); }, 2200); }
    if (a === "changes") say("Sent with your two notes. A new version will show here.", false, "Start over");
    if (a === "back") { clearTimeout(timer); answer.innerHTML = first; }
    var next = answer.querySelector("button"); if (next) next.focus({ preventScroll: true });
  });

  draw();
  // It plays through once, then rests. Never for anyone who asked for less motion.
  if (!still) setTimeout(function () { if (!playing && t === 4) { t = 0; start(); } }, 900);
})();
