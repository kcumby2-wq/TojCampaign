// What people send through the public onboarding form reaches the agents' memory
// only when staff add it, and a minor's only with a guardian's consent at c3 or
// c4. Runs the real routes on the in-memory Supabase stand-in. Made-up data only.
//
//   node --test tests/onboarding-memory.test.js

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { fakeSupabase } = require("./helpers/fake-supabase");

const envBefore = {};
for (const [k, v] of Object.entries({
  SUPABASE_URL: "https://test.invalid",
  SUPABASE_SERVICE_ROLE_KEY: "test-key",
  VOYAGE_API_KEY: "test-key", // the call itself is stubbed below
  ADMIN_EMAILS: "staff@toj.test",
})) {
  envBefore[k] = process.env[k];
  process.env[k] = v;
}

// The route makes its own client: hand it one that reads the current fake.
let sb;
const lib = require.resolve("@supabase/supabase-js");
const libBefore = require.cache[lib];
require.cache[lib] = { id: lib, filename: lib, loaded: true, exports: { createClient: () => ({ from: (n) => sb.from(n), rpc: (...a) => sb.rpc(...a) }) } };

// Nothing leaves this machine: Voyage's answer is made here.
const realFetch = global.fetch;
let voyageCalls = 0;
let voyageDown = false;
global.fetch = async (url, opts) => {
  if (!String(url).includes("voyageai.com")) return realFetch(url, opts);
  voyageCalls += 1;
  if (voyageDown) return { ok: false, status: 500, text: async () => "down", json: async () => ({}) };
  const { input } = JSON.parse(opts.body);
  return { ok: true, json: async () => ({ data: input.map(() => ({ embedding: [0, 0, 0] })) }) };
};

const express = require("express");

let server, base;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = req.headers["x-test-as"];
    if (who === "staff") req.session = { userEmail: "staff@toj.test", userRole: "staff" };
    else if (who === "client") req.session = { userEmail: "someone@client.test", userRole: "client" };
    else req.session = {};
    next();
  });
  app.use("/api/onboarding", require("../routes/onboarding"));
  await new Promise((r) => (server = app.listen(0, r)));
  base = "http://127.0.0.1:" + server.address().port + "/api/onboarding";
});
after(() => {
  server && server.close();
  global.fetch = realFetch;
  if (libBefore) require.cache[lib] = libBefore;
  else delete require.cache[lib];
  for (const [k, v] of Object.entries(envBefore)) v === undefined ? delete process.env[k] : (process.env[k] = v);
});
beforeEach(() => {
  sb = fakeSupabase({ client_documents: [], client_embeddings: [], onboarding_intakes: [] });
  voyageCalls = 0;
  voyageDown = false;
});

async function post(url, body, as) {
  const res = await fetch(base + url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(as ? { "X-Test-As": as } : {}) },
    body: JSON.stringify(body || {}),
  });
  const out = { status: res.status, body: await res.json() };
  await new Promise((r) => setTimeout(r, 30)); // anything it left for later has run
  return out;
}
const adult = (more) =>
  post("/", {
    audience: "business",
    branch: "trail-of-joy",
    subject_name: "Acme Sports",
    contact_email: "pat@acme.test",
    payload: { goal: "typed by a stranger", contact_name: "Pat Example" },
    ...more,
  });
const minor = (more) =>
  post("/", {
    audience: "athlete",
    subject_name: "Test Kid",
    is_minor: true,
    guardian_email: "parent@home.test",
    payload: { position: "WR" },
    ...more,
  });
const add = (id, as = "staff") => post(`/${id}/ingest`, null, as);
// Give a guardian's consent the way it happens: staff make the link, they open it.
const consent = async (id, consent_level) => {
  const { link } = (await post(`/${id}/consent-link`, null, "staff")).body;
  return post("/consent/" + link.split("token=")[1], { consent_level });
};
const docs = () => sb.tables.client_documents;
const chunks = () => sb.tables.client_embeddings;
const row = (id) => sb.tables.onboarding_intakes.find((r) => r.id === id);

test("an adult's answers are saved for staff and kept out of memory", async () => {
  const r = await adult();
  assert.equal(r.status, 200);
  assert.equal(r.body.embedded_queued, false);
  assert.equal(row(r.body.id).payload.goal, "typed by a stranger");
  assert.equal(row(r.body.id).embedded, false);
  assert.equal(docs().length, 0);
  assert.equal(voyageCalls, 0, "and no paid call for a public form");
});

test("a minor's stay out whatever consent level the form claims", async () => {
  for (const consent_level of [null, "c1", "c3", "c4"]) {
    const r = await minor({ consent_level });
    assert.equal(r.status, 200);
    assert.equal(r.body.embedded_queued, false);
  }
  assert.equal(docs().length, 0);
});

test("a guardian's consent doesn't add anything by itself", async () => {
  const { body } = await minor();
  const c = await consent(body.id, "c4");
  assert.equal(c.status, 200);
  assert.equal(c.body.embedded_queued, false);
  assert.equal(row(body.id).consent_status, "granted");
  assert.equal(docs().length, 0);
});

test("staff add an adult's answers once, without the contact details", async () => {
  const { body } = await adult();
  const r = await add(body.id);
  assert.equal(r.status, 200);
  assert.equal(r.body.entry.embedded, true);
  assert.equal(docs().length, 1);
  assert.equal(docs()[0].client_id, body.id);
  assert.equal(docs()[0].metadata.approved_by, "staff@toj.test");
  assert.match(docs()[0].content, /typed by a stranger/);
  assert.match(docs()[0].content, /Acme Sports/);
  assert.ok(!/Pat Example|pat@acme/.test(docs()[0].content));
  assert.equal(chunks().length, 1);

  const again = await add(body.id);
  assert.equal(again.status, 200, "a second press is harmless");
  assert.equal(docs().length, 1);
  assert.equal(chunks().length, 1);
});

test("a minor's needs consent granted at c3 or c4; only c4 carries the name", async () => {
  const pending = (await minor()).body.id;
  assert.equal((await add(pending)).body.error, "consent_needed");

  const priv = (await minor()).body.id;
  await consent(priv, "c1");
  assert.equal((await add(priv)).status, 409, "granted, but private");
  assert.equal(docs().length, 0);

  const named = {};
  for (const level of ["c3", "c4"]) {
    const id = (await minor()).body.id;
    await consent(id, level);
    assert.equal((await add(id)).status, 200, level);
    named[level] = /Test Kid/.test(docs().find((d) => d.client_id === id).content);
  }
  assert.deepEqual(named, { c3: false, c4: true });
});

test("consent taken back means it can't be added", async () => {
  const { body } = await minor({ consent_level: "c4" });
  row(body.id).consent_status = "revoked";
  assert.equal((await add(body.id)).status, 409);
  assert.equal(docs().length, 0);
});

test("if the embedding fails, trying again finishes the same document", async () => {
  const { body } = await adult();
  voyageDown = true;
  const r = await add(body.id);
  assert.equal(r.status, 502);
  assert.equal(row(body.id).embedded, false);
  voyageDown = false;
  assert.equal((await add(body.id)).status, 200);
  assert.equal(docs().length, 1);
  assert.equal(chunks().length, 1);
  assert.equal(row(body.id).embedded, true);
});

test("nobody but staff can add one", async () => {
  const { body } = await adult();
  assert.equal((await add(body.id, null)).status, 401);
  assert.equal((await add(body.id, "client")).status, 403);
  assert.equal((await add("not-an-id")).status, 404);
  assert.equal((await add("22222222-2222-4222-8222-222222222222")).status, 404);
  assert.equal(docs().length, 0);
});
