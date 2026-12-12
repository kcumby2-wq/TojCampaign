// The rooms in the TOJ app (public/app/rooms.js): same rooms as the admin
// bar, every row opens a screen that exists, and each person sees only the
// rows their role and tools open.
//
//   node --test tests/app-rooms.test.js

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

global.window = global.window || {};
const app = require("../public/app/rooms.js");
const admin = require("../public/admin/rooms.js");
const dir = path.join(__dirname, "..", "public", "app");

function who(opts) {
  const RANK = { viewer: 1, member: 2, approver: 3, owner: 4 };
  return {
    isOwner: () => !!opts.owner,
    atLeast: (r) => RANK[opts.owner ? "owner" : opts.role || "viewer"] >= RANK[r],
    hasTool: (t) => !!opts.owner || (opts.tools || []).includes(t),
  };
}

test("same rooms, same order as the admin bar", () => {
  assert.deepEqual(app.ROOMS.map((r) => r.id), admin.ROOMS.map((r) => r.id));
});

test("every app row opens a screen that exists", () => {
  const src = fs.readdirSync(dir).filter((f) => f.endsWith(".js")).map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n");
  const names = new Set();
  for (const m of src.matchAll(/TOJScreens = Object\.assign\(window\.TOJScreens \|\| \{\}, \{([\s\S]*?)\}\);/g)) {
    for (const k of m[1].matchAll(/"?([a-z][a-z0-9-]*)"?\s*:/g)) names.add(k[1]);
  }
  for (const k of ["today", "studio", "kit", "new", "brief", "run", "review", "tools", "tool", "team", "invite", "join", "signin"]) names.add(k);
  for (const r of app.ROOMS) for (const [label, href] of r.rows) {
    if (href.startsWith("#")) assert.ok(names.has(href.slice(1).split("/")[0]), label + " → " + href);
    else assert.ok(fs.existsSync(path.join(__dirname, "..", "public", href)), label + " → " + href);
  }
});

test("a viewer with no tools sees Today and Settings, nothing owner-only", () => {
  const v = app.visible(who({ role: "viewer" }));
  assert.deepEqual(v.map((r) => r.id), ["today", "settings"]);
  assert.deepEqual(v[0].rows.map((x) => x[1]), ["#today"]);
  assert.deepEqual(v[1].rows.map((x) => x[1]), ["#team", "#tools"]);
});

test("tools decide rows: a Pylon events member gets Work, not Library", () => {
  const v = app.visible(who({ role: "member", tools: ["gfs"] }));
  const work = v.find((r) => r.id === "work");
  assert.deepEqual(work.rows.map((x) => x[1]), ["#events", "#gfs-desk"]);
  assert.equal(v.find((r) => r.id === "library"), undefined);
});

test("films need member and the studio tool", () => {
  assert.ok(!app.allowed("member+tool:studio", who({ role: "viewer", tools: ["studio"] })));
  assert.ok(app.allowed("member+tool:studio", who({ role: "member", tools: ["studio"] })));
});

test("the owner sees all eight rooms", () => {
  assert.equal(app.visible(who({ owner: true })).length, 8);
});
