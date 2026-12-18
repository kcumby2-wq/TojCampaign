// The owner-only "Your agents for this room" panel on the campaign room's
// Agents tab (public/admin/workspace.html). The page is one file with an
// inline script, so this pulls the room-to-area rule out of it and runs it.

"use strict";

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const html = fs.readFileSync(path.join(__dirname, "..", "public", "admin", "workspace.html"), "utf8");

function load() {
  const areas = html.match(/var ROOM_AREAS = \{[^\n]*\};/);
  const fn = html.match(/function roomAgents\(slug, list\) \{[\s\S]*?\n  \}/);
  assert.ok(areas && fn, "ROOM_AREAS and roomAgents are in the page");
  const ctx = {};
  vm.runInNewContext(areas[0] + "\n" + fn[0] + "\nthis.roomAgents = roomAgents;", ctx);
  return ctx.roomAgents;
}

const list = [
  { name: "Pylon stops agent", kind: "scheduled", area: "Pylon / GFS", health: "ok" },
  { name: "STL front desk", kind: "scheduled", area: "Sky's the Limit", health: "ok" },
  { name: "TXHS agent", kind: "scheduled", area: "TXHS", health: "ok" },
  { name: "SportsClippers takedowns", kind: "scheduled", area: "Subject Medias", health: "not_yet" },
  { name: "Finance clerk", kind: "scheduled", area: "Company", health: "failed" },
  { name: "Slate run A", kind: "scheduled", area: "Content", health: "ok" },
  { name: "Deleted one", kind: "scheduled", area: "Company", health: "gone" },
  { name: "TOJ agents console", kind: "console", area: "Company", health: "console" },
];
const names = (xs) => xs.map((a) => a.name);

test("each partner room shows only its own area", () => {
  const roomAgents = load();
  assert.deepStrictEqual(names(roomAgents("pylon", list)), ["Pylon stops agent"]);
  assert.deepStrictEqual(names(roomAgents("skys-the-limit", list)), ["STL front desk"]);
  assert.deepStrictEqual(names(roomAgents("txhs-outlet", list)), ["TXHS agent"]);
});

test("the TOJ companies room shows every area the other rooms don't claim", () => {
  const roomAgents = load();
  assert.deepStrictEqual(names(roomAgents("toj", list)), ["SportsClippers takedowns", "Finance clerk", "Slate run A"]);
});

test("deleted agents and consoles never show, and an unknown room shows none", () => {
  const roomAgents = load();
  for (const slug of ["pylon", "skys-the-limit", "txhs-outlet", "toj"]) {
    for (const a of roomAgents(slug, list)) {
      assert.strictEqual(a.kind, "scheduled");
      assert.notStrictEqual(a.health, "gone");
    }
  }
  assert.strictEqual(roomAgents("a-new-room", list).length, 0);
  assert.strictEqual(roomAgents("toj", null).length, 0);
});

test("the panel asks the staff-only agents list only for the room's owner", () => {
  const fn = html.match(/function ownAgents\(m\) \{[\s\S]*?\n  \}\n/);
  assert.ok(fn, "ownAgents is in the page");
  const body = fn[0];
  const guard = body.indexOf("if (!owner()");
  const call = body.indexOf('fetch("/api/cos-agents"');
  assert.ok(guard > -1 && call > -1 && guard < call, "owner check comes before the request");
  assert.match(body, /Only you see this panel/);
  assert.match(html, /return banner\(say\(r\), "bad"\);\n        ownAgents\(m\);/);
});
