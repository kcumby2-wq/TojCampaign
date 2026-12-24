// Nobody is marked as paid without a payment: the plan upgrade and the template
// purchase answer "not on sale yet" and write nothing. JSON files are backed up
// and restored around the run.
//
//   node --test tests/paid-status.test.js

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const express = require("express");

const DB = path.join(__dirname, "..", "db");
const F = Object.fromEntries(["subscriptions", "marketplace_templates", "marketplace_purchases"].map((n) => [n, path.join(DB, n + ".json")]));
const kept = new Map();
let server, base;

before(async () => {
  for (const f of Object.values(F)) kept.set(f, fs.existsSync(f) ? fs.readFileSync(f) : null);
  fs.writeFileSync(F.subscriptions, "[]");
  fs.writeFileSync(F.marketplace_purchases, "[]");
  fs.writeFileSync(F.marketplace_templates, JSON.stringify([{ id: "mt-1", name: "Launch", priceCents: 1900 }]));
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { userEmail: "maker@toj.test", userRole: "creator" };
    next();
  });
  app.use("/api/billing", require("../routes/billing"));
  app.use("/api/marketplace", require("../routes/marketplace"));
  await new Promise((r) => (server = app.listen(0, r)));
  base = "http://127.0.0.1:" + server.address().port;
});
after(() => {
  server && server.close();
  for (const [f, was] of kept) was ? fs.writeFileSync(f, was) : fs.existsSync(f) && fs.unlinkSync(f);
});

const call = (method, url, body) =>
  fetch(base + url, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

test("asking for a paid plan changes nothing", async () => {
  for (const plan of ["pro", "unlimited"]) {
    const r = await call("POST", "/api/billing/upgrade", { plan });
    assert.equal(r.status, 503);
    assert.equal(r.body.error, "checkout_not_available");
    assert.ok(!r.body.success);
  }
  assert.equal(fs.readFileSync(F.subscriptions, "utf8"), "[]");
  assert.equal((await call("GET", "/api/billing/subscription")).body.plan, "free");
});

test("asking for a paid template doesn't unlock it", async () => {
  const r = await call("POST", "/api/marketplace/purchase", { templateId: "mt-1" });
  assert.equal(r.status, 503);
  assert.equal(r.body.error, "checkout_not_available");
  assert.equal(fs.readFileSync(F.marketplace_purchases, "utf8"), "[]");
  assert.equal((await call("GET", "/api/marketplace/templates")).body[0].unlocked, false);
});
