// The rooms bar (public/admin/rooms.js): every admin page loads it, every
// admin page has a room, and no page sits in two rooms.
//
//   node --test tests/admin-rooms.test.js

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

global.window = {};
const { ROOMS, roomFor } = require("../public/admin/rooms.js");
const dir = path.join(__dirname, "..", "public", "admin");
const pages = fs.readdirSync(dir).filter((f) => f.endsWith(".html"));

test("seven rooms plus Settings, in order", () => {
  assert.deepEqual(ROOMS.map((r) => r.name), ["Today", "Clients", "Work", "Library", "Money", "Growth", "Agents", "Settings"]);
});

test("every admin page loads the bar and has a room", () => {
  for (const f of pages) {
    const html = fs.readFileSync(path.join(dir, f), "utf8");
    assert.match(html, /<script src="\/admin\/rooms\.js" defer><\/script>/, f + " loads rooms.js");
    assert.ok(roomFor("/admin/" + f), f + " has a room");
  }
});

test("no link sits in two rooms, and outside links are https", () => {
  const seen = new Set();
  for (const r of ROOMS) for (const [, href] of r.pages) {
    assert.ok(!seen.has(href), href + " appears once");
    seen.add(href);
    assert.ok(href.startsWith("/") || href.startsWith("https://"), href);
  }
});

test("the Command Center is Today", () => {
  assert.equal(roomFor("/admin/command-center.html"), "today");
  assert.equal(roomFor("/admin/action-queue.html"), "today");
});
