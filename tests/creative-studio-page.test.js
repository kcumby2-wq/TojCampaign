// The Creative Studio's front page, its address, and Edit on a board card.
//
//   node --test tests/creative-studio-page.test.js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { bannedIn } = require("../utils/os");
const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const page = read("public/creative-studio.html"), js = read("public/js/creative-studio.js");
const words = page.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ") + js.replace('"transform"', ""); // the drawing attribute

test("the page keeps the house words, names no partner and shows no footage", () => {
  assert.deepEqual(bannedIn(words), []);
  assert.doesNotMatch(words, /Hooks|Pylon|Subject (Report|Medias)|Sky.s the Limit/i);
  assert.doesNotMatch(words, /exposure|scholarship|ranking|\$\d/i);
  assert.doesNotMatch(page, /<video|<img|\.mp4/i, "the clip is drawn");
});

test("the clip on the page saves and sends nothing", () => {
  assert.doesNotMatch(js, /fetch\(|XMLHttpRequest|sendBeacon|localStorage|document\.cookie/);
  assert.match(js, /prefers-reduced-motion/);
});

test("sign in and the demo go to the rooms address, and every page linked here exists", () => {
  const links = [...page.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(links.includes("https://toj-rooms.vercel.app/room") && links.includes("https://toj-rooms.vercel.app/demo"));
  for (const l of links) {
    const f = l.replace("https://www.tojcampaign.com", "");
    if (f.startsWith("https://toj-rooms.vercel.app/")) continue;
    assert.ok(fs.existsSync(path.join(root, "public", f === "/" ? "index.html" : f)), l);
  }
  assert.ok(fs.existsSync(path.join(root, "public/og/og-creative-studio.png")));
});

test("the Studio's address opens this page, and the rooms and the app keep theirs", () => {
  const { redirects } = JSON.parse(read("vercel.json"));
  // The first redirect that fits, as Vercel picks it.
  const go = (host, source) => (redirects.find((r) => r.source === source && (r.has || []).every((h) => h.type === "host" && h.value === host)) || {}).destination;
  assert.equal(go("toj-creative-studio.vercel.app", "/"), "/creative-studio.html");
  assert.equal(go("toj-creative-studio.vercel.app", "/room"), "https://toj-rooms.vercel.app/room");
  assert.equal(go("toj-creative-studio.vercel.app", "/demo"), "https://toj-rooms.vercel.app/demo");
  assert.equal(go("toj-rooms.vercel.app", "/"), "/room");
  assert.equal(go("toj-rooms.vercel.app", "/room"), undefined, "no loop");
  assert.equal(go("www.tojcampaign.com", "/"), undefined, "the home page stays");
  assert.equal(go("www.tojcampaign.com", "/studio"), "/app/#studio");
  assert.equal(go("www.tojcampaign.com", "/creative-studio"), "/creative-studio.html");
});

test("a board card can be edited by whoever added it, or Kyron", () => {
  const room = read("public/admin/workspace.html");
  assert.match(room, /else if \(i\.mine \|\| d\.owner\) \{\s*var ed = btn\("Edit"/);
  assert.match(room, /function boardEdit\(c, i, d\)/);
});
