// The page builder shows its owner what strangers typed: a sign-up's name and
// email, and the utm_source on a link. It has to show as text, never run. And the
// public sign-up form takes text only: an email that wasn't text used to stop the
// server. Runs the page's own code and the real route on the JSON fallback.
//
//   node --test tests/page-builder-escaping.test.js

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

delete process.env.MAILCHIMP_API_KEY;
// The route's two JSON files, kept in this process: other test files use the
// real ones at the same time.
const files = { "landing_pages.json": "[]", "email_subscribers.json": "[]" };
const mine = (f) => typeof f === "string" && path.basename(path.dirname(f)) === "db" && path.basename(f) in files;
const real = { existsSync: fs.existsSync, readFileSync: fs.readFileSync, writeFileSync: fs.writeFileSync };
fs.existsSync = (f) => mine(f) || real.existsSync(f);
fs.readFileSync = (f, ...a) => (mine(f) ? files[path.basename(f)] : real.readFileSync(f, ...a));
fs.writeFileSync = (f, data, ...a) => (mine(f) ? void (files[path.basename(f)] = String(data)) : real.writeFileSync(f, data, ...a));
const html = fs.readFileSync(path.join(__dirname, "..", "public", "pages.html"), "utf8");

const EVIL = `<img src=x onerror="alert(1)">'`;
const PAGE_ID = "escaping-test-page";

// One function out of the page's script, by name.
function source(name) {
  const at = html.search(new RegExp(`(async )?function ${name}\\(`));
  assert.ok(at > 0, name + " is in pages.html");
  const end = html.indexOf("\n    }\n", at);
  return html.slice(at, end + 6);
}
// Run it with a stand-in page, and give back the HTML it wrote.
async function draw(name, globals) {
  const els = {};
  const ctx = {
    document: { getElementById: (id) => (els[id] = els[id] || { style: {}, classList: { add() {}, remove() {} } }) },
    console,
    updateTabCounts() {},
    ...globals,
  };
  const esc = html.match(/const esc = .*;/)[0];
  await vm.runInNewContext(`${esc}\n${source(name)}\n${name}()`, ctx);
  return Object.values(els).map((e) => e.innerHTML || "").join("\n");
}
const answers = (data) => async () => ({ ok: true, json: async () => data });

test("a subscriber's name and email show as text", async () => {
  const s = { email: EVIL, name: EVIL, pageId: EVIL, createdAt: "2026-12-24T12:00:00Z" };
  const out = await draw("loadSubscribers", { fetch: answers([s]) });
  assert.match(out, /&lt;img src=x onerror=&quot;/);
  assert.ok(!out.includes("<img"), out);
});

test("a link's source and a page's title show as text", async () => {
  const out = await draw("loadDashboardAnalytics", {
    fetch: answers({
      totals: { pages: 1, totalClicks: 1, clicksLast7Days: 1, clicksLast30Days: 1 },
      trend: [], byDay: {}, bySource: { [EVIL]: 3 }, byDevice: { mobile: 1, desktop: 2 },
      topPages: [{ title: EVIL, slug: EVIL, clicks: 3 }],
    }),
  });
  assert.match(out, /&lt;img src=x onerror=&quot;/);
  assert.ok(!out.includes("<img"), out);
});

test("nothing typed is written into the page without the escape", () => {
  const at = html.indexOf("const esc =");
  assert.ok(at > 0, "the page has its escape");
  const script = html.slice(at);
  for (const raw of ["${s.email}", "${s.name", "${s.pageId", "${source}", "${page.pageTitle}", "'${page.slug}'", "${p.title}", "${p.slug}", "${page.customizations["])
    assert.ok(!script.includes(raw), raw + " is written raw");
});

// ---------- the sign-up form ----------

let server, base;
before(async () => {
  files["landing_pages.json"] = JSON.stringify([{ id: PAGE_ID, ownerEmail: "o@toj.test", slug: PAGE_ID, published: true }]);
  const express = require("express");
  const app = express();
  app.use(express.json());
  app.use("/api/email", require("../routes/email"));
  await new Promise((r) => (server = app.listen(0, r)));
  base = "http://127.0.0.1:" + server.address().port;
});
after(() => {
  server && server.close();
  Object.assign(fs, real);
});
let visitors = 0; // each a new visitor, so the form's limit isn't what's tested
const signUp = (body) =>
  fetch(base + "/api/email/capture", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": `203.0.113.${(visitors += 1)}` },
    body: JSON.stringify(body),
  }).then((r) => r.status);
const saved = () => JSON.parse(files["email_subscribers.json"]);

test("the sign-up form turns away anything that isn't an email", async () => {
  for (const email of [1, true, ["a@b.test"], { a: 1 }, "nope", EVIL, `"<b>"@x.test`, "a".repeat(250) + "@b.test"])
    assert.equal(await signUp({ pageId: PAGE_ID, email }), 400, JSON.stringify(email).slice(0, 40));
  assert.equal(await signUp({ pageId: PAGE_ID, email: " Fan@Home.test ", name: " Fan " }), 200);
  assert.equal(await signUp({ pageId: PAGE_ID, email: "two@home.test", name: { a: 1 } }), 200);
  assert.deepEqual(saved().map((s) => [s.email, s.name]), [["Fan@Home.test", "Fan"], ["two@home.test", ""]]);
});
