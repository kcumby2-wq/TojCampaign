// The limits on sign-in, sign-up and the public forms, and the 10-character
// password minimum. Runs the real routes on the JSON fallback (no Supabase, no
// network). Every request here is one the route turns down, so nothing is saved.
//
//   node --test tests/public-limits.test.js

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

const express = require("express");
const session = require("express-session");

let server, base;
const auth = require("../routes/auth");

before(async () => {
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json());
  app.use(session({ secret: "limits-test", resave: false, saveUninitialized: false }));
  app.use("/api/auth", auth);
  app.use("/api/waitlist", require("../routes/waitlist"));
  app.use("/api/onboarding", require("../routes/onboarding"));
  app.use("/api/intake", require("../routes/intake"));
  app.use("/api/analytics", require("../routes/analytics"));
  app.use("/api/email", require("../routes/email"));
  await new Promise((r) => (server = app.listen(0, r)));
  base = "http://127.0.0.1:" + server.address().port;
});
after(() => server && server.close());
beforeEach(() => auth._resetLimits());

// from: the visitor X-Forwarded-For names; via: the connection the proxy saw
// (the last hop, which is what req.ip reads with one trusted proxy).
const post = (url, body, from, via = "198.51.100.1") =>
  fetch(base + url, { method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": `${from}, ${via}` }, body: JSON.stringify(body) }).then(async (r) => ({
    status: r.status,
    retry: r.headers.get("retry-after"),
    body: await r.json().catch(() => ({})),
  }));
async function statuses(n, send) {
  const out = [];
  for (let i = 0; i < n; i++) out.push((await send(i)).status);
  return out;
}

test("sign-in: 20 tries per visitor, then 429; another visitor isn't held up", async () => {
  const wrong = { email: "nobody@toj.test", password: "wrong-password" };
  const s = await statuses(20, () => post("/api/auth/login", wrong, "203.0.113.1"));
  assert.ok(s.every((x) => x === 401), s.join());
  const over = await post("/api/auth/login", wrong, "203.0.113.1");
  assert.equal(over.status, 429);
  assert.equal(over.body.error, "too_many_tries");
  assert.ok(over.body.message && Number(over.retry) > 0);
  assert.equal((await post("/api/auth/login", wrong, "203.0.113.2")).status, 401);
});

test("sign-in: a made-up visitor address each time still stops at 30 per account", async () => {
  const go = (i, email, via) => post("/api/auth/login", { email, password: "guess-" + i }, `203.0.113.${i + 1}`, via);
  const s = await statuses(31, (i) => go(i, "owner@toj.test", "198.51.100.7"));
  assert.deepEqual([s.slice(0, 30).every((x) => x === 401), s[30]], [true, 429]);
  // It holds that connection only: the owner still signs in from elsewhere.
  assert.equal((await go(40, "Owner@toj.test", "198.51.100.8")).status, 401);
});

test("sign-up: 10 characters at least, and 10 tries an hour per visitor", async () => {
  const short = await post("/api/auth/register", { email: "a@toj.test", password: "123456789" }, "203.0.113.20");
  assert.equal(short.status, 400);
  assert.deepEqual([short.body.error, short.body.min], ["password_too_short", 10]);
  // Ten characters get past the length check (an array or number doesn't slip by).
  assert.equal((await post("/api/auth/register", { email: "a@toj.test", password: ["1", "2", "3", "4", "5"] }, "203.0.113.20")).status, 400);
  await statuses(8, () => post("/api/auth/register", { email: "not-an-email", password: "1234567890" }, "203.0.113.20"));
  assert.equal((await post("/api/auth/register", { email: "not-an-email", password: "1234567890" }, "203.0.113.20")).status, 429);
});

for (const [url, body, max] of [
  ["/api/waitlist", { email: "bad" }, 12],
  ["/api/intake", {}, 12],
  ["/api/intake/foundation-score", {}, 12],
  ["/api/email/capture", {}, 12],
  ["/api/onboarding", {}, 60],
  ["/api/analytics/track", {}, 120],
])
  test(`${url}: ${max} per visitor in 10 minutes, then 429`, async () => {
    const s = await statuses(max + 1, () => post(url, body, "203.0.113.50"));
    assert.ok(s.slice(0, max).every((x) => x === 400), s.join());
    assert.equal(s[max], 429);
    assert.equal((await post(url, body, "203.0.113.51")).status, 400, "someone else can still send it");
  });

test("a form's flood breaker counts the real connection, whatever the visitor address says", async () => {
  const H = require("../utils/pylon-http");
  const limit = H.limitPublic(5, 1000, { perPeer: 3 });
  const hit = (from) => {
    let status = "next";
    const res = { set() {}, status(s) { status = s; return this; }, json() { return this; } };
    limit({ headers: { "x-forwarded-for": from }, ip: "198.51.100.9" }, res, () => {});
    return status;
  };
  assert.deepEqual(["203.0.113.1", "203.0.113.2", "203.0.113.3", "203.0.113.4"].map(hit), ["next", "next", "next", 429]);
  limit.reset();
  assert.equal(hit("203.0.113.5"), "next");
});
