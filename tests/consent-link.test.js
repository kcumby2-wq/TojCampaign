// A guardian's consent link: only its hash is kept, staff see it once, and a
// link sent before migration 057 still opens. Runs the real routes and the real
// migrations on a throwaway Postgres. Made-up data only.
//
//   TEST_DATABASE_URL=postgres://… node --test tests/consent-link.test.js

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) {
  test("consent links on Postgres (skipped: set TEST_DATABASE_URL to a throwaway Postgres)", { skip: true }, () => {});
  return;
}

const envBefore = {};
for (const [k, v] of Object.entries({ SUPABASE_URL: "https://test.invalid", SUPABASE_SERVICE_ROLE_KEY: "test-key", ADMIN_EMAILS: "staff@toj.test" })) {
  envBefore[k] = process.env[k];
  process.env[k] = v;
}
const { makeSchema, pgSupabase } = require("./helpers/pg-supabase");
const S = "gfs_consent_link_test";
let sb;
const lib = require.resolve("@supabase/supabase-js");
const libBefore = require.cache[lib];
require.cache[lib] = { id: lib, filename: lib, loaded: true, exports: { createClient: () => ({ from: (n) => sb.from(n) }) } };

const express = require("express");
const sha = (t) => crypto.createHash("sha256").update(t).digest("hex");
const migration = (f) => fs.readFileSync(path.join(__dirname, "..", "db", "migrations", f), "utf8").replace(/public\./g, `${S}.`);
let pool, server, base;
const q = async (sql, params) => (await pool.query(sql, params)).rows;
const rowOf = async (id) => (await q("select * from onboarding_intakes where id = $1", [id]))[0];

// Rows as the app before this one left them, plain text and all.
const old = { waiting: "a".repeat(48), used: "b".repeat(48), window: "c".repeat(48) };
const ids = {};
async function oldRow(key, status) {
  const [r] = await q(
    `insert into onboarding_intakes (audience, subject_name, is_minor, guardian_email, consent_status, consent_token) values ('athlete', 'Test Kid', true, 'parent@home.test', $1, $2) returning id`,
    [status, old[key]]
  );
  ids[key] = r.id;
}

before(async () => {
  pool = await makeSchema(URL_, S, ["009_onboarding_intakes.sql", "012_consent_token.sql"]);
  sb = pgSupabase(pool, S);
  await oldRow("waiting", "pending");
  await oldRow("used", "granted");
  await pool.query(migration("057_consent_token_hash.sql"));
  await pool.query(migration("057_consent_token_hash.sql")); // safe to run twice

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { staff: { userEmail: "staff@toj.test", userRole: "staff" }, client: { userEmail: "x@client.test", userRole: "client" } }[req.headers["x-test-as"]] || {};
    next();
  });
  app.use("/api/onboarding", require("../routes/onboarding"));
  await new Promise((r) => (server = app.listen(0, r)));
  base = "http://127.0.0.1:" + server.address().port + "/api/onboarding";
});
after(async () => {
  server && server.close();
  if (libBefore) require.cache[lib] = libBefore;
  else delete require.cache[lib];
  for (const [k, v] of Object.entries(envBefore)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  if (pool) await pool.end();
});

async function call(method, url, body, as) {
  const res = await fetch(base + url, {
    method,
    headers: { "Content-Type": "application/json", ...(as ? { "X-Test-As": as } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body || {}),
  });
  return { status: res.status, body: await res.json() };
}
const minor = async () =>
  (await call("POST", "/", { audience: "athlete", subject_name: "Test Kid", is_minor: true, guardian_email: "parent@home.test", payload: { position: "WR" } })).body.id;
const makeLink = async (id, as = "staff") => call("POST", `/${id}/consent-link`, null, as);
const tokenIn = (r) => new URLSearchParams(r.body.link.split("?")[1]).get("token");

test("a link sent before the change still opens, and the hash itself opens nothing", async () => {
  assert.equal((await rowOf(ids.waiting)).consent_token_hash, sha(old.waiting));
  assert.equal((await rowOf(ids.used)).consent_token_hash, null, "a used one isn't brought back");
  const r = await call("GET", "/consent/" + old.waiting);
  assert.equal(r.status, 200);
  assert.equal(r.body.athlete_first_name, "Test");
  assert.equal((await call("GET", "/consent/" + sha(old.waiting))).status, 404, "reading the database isn't enough");
  assert.equal((await call("GET", "/consent/" + old.used)).status, 404);
});

test("staff make a link; it comes back once and only its hash is saved", async () => {
  const id = await minor();
  assert.equal((await rowOf(id)).consent_token_hash, null, "none until someone asks");
  const r = await makeLink(id);
  assert.equal(r.status, 200);
  const token = tokenIn(r);
  assert.match(token, /^[0-9a-f]{48}$/);
  const row = await rowOf(id);
  assert.equal(row.consent_token_hash, sha(token));
  assert.ok(!JSON.stringify(row).includes(token));

  const list = await call("GET", "/list", null, "staff");
  const seen = list.body.entries.find((e) => e.id === id);
  assert.equal(seen.consent_link, true);
  for (const secret of [token, sha(token), old.waiting, sha(old.waiting), "consent_token"])
    assert.ok(!JSON.stringify([list.body, r.body.entry]).includes(secret), "not in what the CRM gets: " + secret.slice(0, 16));
});

test("a new link replaces the old one, and works once", async () => {
  const id = await minor();
  const first = tokenIn(await makeLink(id));
  const second = tokenIn(await makeLink(id));
  assert.equal((await call("GET", "/consent/" + first)).status, 404);
  const ok = await call("POST", "/consent/" + second, { consent_level: "c3", guardian_name: "Pat" });
  assert.equal(ok.status, 200);
  const row = await rowOf(id);
  assert.deepEqual([row.consent_status, row.consent_level, row.guardian_name, row.consent_token_hash], ["granted", "c3", "Pat", null]);
  assert.equal((await call("POST", "/consent/" + second, { consent_level: "c4" })).status, 404, "used");
  assert.equal((await makeLink(id)).body.error, "no_consent_needed");
});

test("only staff can make one, and only for a minor who's waiting", async () => {
  const id = await minor();
  assert.equal((await makeLink(id, null)).status, 401);
  assert.equal((await makeLink(id, "client")).status, 403);
  assert.equal((await rowOf(id)).consent_token_hash, null);
  const adult = (await call("POST", "/", { audience: "coach", subject_name: "A Coach", contact_email: "coach@home.test", payload: {} })).body.id;
  assert.equal((await makeLink(adult)).status, 409);
  assert.equal((await makeLink("not-an-id")).status, 404);
});

test("058 removes the plain text; a waiting link still opens, a used one stays used", async () => {
  await oldRow("window", "pending"); // made by the old app between 057 and the deploy
  const used = await call("POST", "/consent/" + old.waiting, { consent_level: "c1" });
  assert.equal(used.status, 200);
  assert.equal((await rowOf(ids.waiting)).consent_token, old.waiting, "the old column still holds it here");

  await pool.query(migration("058_drop_consent_token.sql"));
  await pool.query(migration("058_drop_consent_token.sql")); // safe to run twice
  await pool.query(migration("057_consent_token_hash.sql")); // and 057 after it
  assert.ok(!("consent_token" in (await rowOf(ids.window))));
  assert.equal((await call("GET", "/consent/" + old.window)).status, 200);
  assert.equal((await call("GET", "/consent/" + old.waiting)).status, 404);
  assert.equal((await call("GET", "/consent/" + old.used)).status, 404);
  assert.ok(await minor(), "and the public form still saves");
});
