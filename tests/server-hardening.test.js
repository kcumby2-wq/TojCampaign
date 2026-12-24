// server.js itself: it won't start in production without SESSION_SECRET, the
// old stub routes are gone, and /pages/:slug shows published pages only, with
// everything a user typed escaped. Starts the real server on a spare port. The
// two JSON files it reads are backed up and restored around the run.
//
//   node --test tests/server-hardening.test.js

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("child_process");
const fs = require("fs");
const net = require("net");
const path = require("path");
const { renderLandingPage, safeUrl } = require("../utils/landing-page");

const ROOT = path.join(__dirname, "..");
const PAGES = path.join(ROOT, "db", "landing_pages.json");
const TEMPLATES = path.join(ROOT, "db", "templates_data.json");
const kept = new Map();

const TEMPLATE = {
  id: "t-1",
  css: ".x{color:red}",
  html: "<h1>{{heading}}</h1><img src='{{profileImage}}' alt='x'><div style='background-image: url({{heroImage}})'></div><a href='{{ctaLink}}'>{{ctaText}}</a><ul>{{featuresList}}</ul>{{linksGrid}}<p>{{notFilled}}</p>",
};
const BAD = "<script>alert(1)</script>";
const page = (slug, published, over = {}) => ({ id: "p-" + slug, slug, published, templateId: "t-1", pageTitle: "Title " + BAD, customizations: { heading: BAD }, ...over });

function start(env) {
  const clean = { PATH: process.env.PATH, HOME: process.env.HOME, REPORTS_ENABLED: "false" };
  const child = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...clean, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  child.out = "";
  child.stdout.on("data", (d) => (child.out += d));
  child.stderr.on("data", (d) => (child.out += d));
  child.done = new Promise((r) => child.on("exit", (code) => r(code)));
  return child;
}
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => r(port)); }); });
async function running(child) {
  for (let i = 0; i < 100 && !/running/i.test(child.out); i++) {
    if (child.exitCode !== null) throw new Error("the server stopped:\n" + child.out);
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.match(child.out, /running/i);
}

let server, base;
before(async () => {
  for (const f of [PAGES, TEMPLATES]) kept.set(f, fs.existsSync(f) ? fs.readFileSync(f) : null);
  fs.writeFileSync(TEMPLATES, JSON.stringify([TEMPLATE]));
  fs.writeFileSync(PAGES, JSON.stringify([page("draft", false), page("odd", "true"), page("both", false), page("both", true, { id: "p-live" }), page("live", true)]));
  const port = await freePort();
  server = start({ PORT: String(port), NODE_ENV: "production", SESSION_SECRET: "a-test-secret" });
  base = "http://127.0.0.1:" + port;
  await running(server);
});
after(async () => {
  if (server) {
    server.kill();
    await server.done;
  }
  for (const [f, was] of kept) was ? fs.writeFileSync(f, was) : fs.existsSync(f) && fs.unlinkSync(f);
});

test("production without SESSION_SECRET (or a blank one) doesn't start, and says why", async () => {
  for (const env of [{}, { SESSION_SECRET: "  " }]) {
    const child = start({ PORT: String(await freePort()), NODE_ENV: "production", ...env });
    assert.equal(await child.done, 1);
    assert.match(child.out, /SESSION_SECRET is not set/);
    assert.doesNotMatch(child.out, /running/i);
  }
});

test("elsewhere it starts without one, and no fixed secret is left in the code", async () => {
  const child = start({ PORT: String(await freePort()) });
  await running(child);
  child.kill();
  await child.done;
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, "server.js"), "utf8"), /change-me/);
});

test("a draft is a 404, and so is anything but published === true", async () => {
  for (const slug of ["draft", "odd", "nowhere"]) assert.equal((await fetch(`${base}/pages/${slug}`)).status, 404, slug);
  assert.equal((await fetch(`${base}/pages/live`)).status, 200);
  const both = await fetch(`${base}/pages/both`);
  assert.equal(both.status, 200, "a draft with the same address doesn't hide the live page");
  assert.match(await both.text(), /p-live/);
});

test("a published page shows what was typed as text, never as markup", async () => {
  const html = await (await fetch(`${base}/pages/live`)).text();
  assert.ok(!html.includes(BAD));
  assert.match(html, /<title>Title &lt;script&gt;alert\(1\)&lt;\/script&gt;<\/title>/);
  assert.match(html, /<h1>&lt;script&gt;/);
  assert.match(html, /<style>\.x\{color:red\}<\/style>/, "the template's own markup stays");
});

test("the old stub routes are gone", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const send = (url, body) => fetch(base + url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await send("/api/campaigns", { clientOrgId: id, name: "x" })).status, 404);
  assert.equal((await send(`/api/leads/${id}/convert`, { revenueAmount: 1 })).status, 404);
  assert.equal((await send("/api/track/event", { type: "click" })).status, 404);
  // Under /api/billing, which asks for a sign-in first.
  assert.equal((await send("/api/billing/create-invoice", { clientOrgId: id, amount: 1 })).status, 401);
});

// ── The renderer, value by value ─────────────────────────────────────────
const render = (customizations, over) => renderLandingPage(page("x", true, { customizations, ...over }), TEMPLATE);

test("quotes can't end an attribute, and a link must be a web address", () => {
  const html = render({ profileImage: "x' onerror='alert(1)", ctaLink: "javascript:alert(1)", ctaText: "Go \"now\"", heroImage: "https://a.test/i.png);color:red;x:url(" });
  assert.ok(!/onerror='/.test(html));
  assert.ok(!/javascript:/i.test(html));
  assert.match(html, /<a href='#'>Go &quot;now&quot;<\/a>/);
  assert.match(html, /url\(https:\/\/a\.test\/i\.png%29;color:red;x:url%28\)/, "still inside the one url()");
});

test("ordinary links still work", () => {
  for (const ok of ["https://a.test/x?y=1", "http://a.test/", "mailto:a@b.test", "tel:+12145550100", "/shop", "#more"]) assert.equal(safeUrl(ok), ok);
  for (const no of ["javascript:alert(1)", " JaVaScRiPt:alert(1)", "java\nscript:alert(1)", "data:text/html,x", "vbscript:x", "//evil.test", "/\\evil.test", "", null, undefined]) assert.ok(!/^\s*(java|vb|data|\/[/\\])/i.test(safeUrl(no)), String(no));
  assert.match(render({ ctaLink: "https://a.test/?a=1&b=2", ctaText: "x" }), /href='https:\/\/a\.test\/\?a=1&amp;b=2'/);
});

test("the features and links lists escape each part", () => {
  const html = render({ featuresList: `Fast, ${BAD}`, linksGrid: JSON.stringify([{ url: "javascript:alert(1)", title: BAD, description: "<b>x</b>" }, null, { url: "https://a.test/", title: "A" }]) });
  assert.match(html, /<li>Fast<\/li><li>&lt;script&gt;/);
  assert.match(html, /<a class='link-card' href='#'[^>]*><h3>&lt;script&gt;.*&lt;b&gt;x/);
  assert.match(html, /href='https:\/\/a\.test\/'/);
  assert.ok(!html.includes(BAD));
  for (const odd of ["not json", "{}", "null"]) assert.doesNotThrow(() => render({ linksGrid: odd }));
});

test("one value can't pull in another, use $ patterns, or break the page's script", () => {
  const html = render({ heading: "{{ctaText}} $& $1", ctaText: "secret" });
  assert.match(html, /<h1>\{\{ctaText\}\} \$&amp; \$1<\/h1>/);
  assert.match(html, /<p>\{\{notFilled\}\}<\/p>/);
  assert.ok(!render({}, { id: '"</script><script>alert(1)//' }).includes("</script><script>alert(1)"));
  assert.doesNotThrow(() => render(null));
  assert.doesNotThrow(() => render({ "a(": 1, constructor: "x", heading: { a: 1 } }));
});
