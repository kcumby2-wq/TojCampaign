// The public Foundation Score form against a client already on file: it may
// start a client record, never change one, and never put its text in a
// client's memory. And the portal keeps showing a delivered Transcript.
// Runs the real routes on the in-memory Supabase stand-in. Made-up data only.
//
//   node --test tests/foundation-score.test.js

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { fakeSupabase } = require("./helpers/fake-supabase");

const envBefore = {};
for (const [k, v] of Object.entries({
  SUPABASE_URL: "https://test.invalid",
  SUPABASE_SERVICE_ROLE_KEY: "test-key",
  VOYAGE_API_KEY: undefined, // nothing leaves this machine
})) {
  envBefore[k] = process.env[k];
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}

// The routes make their own client: hand them one that reads the current fake.
let sb;
const lib = require.resolve("@supabase/supabase-js");
const libBefore = require.cache[lib];
require.cache[lib] = { id: lib, filename: lib, loaded: true, exports: { createClient: () => ({ from: (n) => sb.from(n), rpc: (...a) => sb.rpc(...a) }) } };

const express = require("express");

const CLIENT = Object.freeze({
  id: "11111111-1111-4111-8111-111111111111",
  email: "owner@client.test",
  operator_name: "Real Owner",
  business_name: "Real Business",
  vertical: "nonprofit",
  tier: "premium",
  monthly_price_usd: 499,
  status: "active",
  updated_at: "2026-10-01T00:00:00.000Z",
});

let server, base;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { userEmail: CLIENT.email, userRole: "client" };
    next();
  });
  app.use("/api/intake", require("../routes/intake"));
  app.use("/api/client", require("../routes/client"));
  await new Promise((r) => (server = app.listen(0, r)));
  base = "http://127.0.0.1:" + server.address().port;
});
after(() => {
  server && server.close();
  if (libBefore) require.cache[lib] = libBefore;
  else delete require.cache[lib];
  for (const [k, v] of Object.entries(envBefore)) v === undefined ? delete process.env[k] : (process.env[k] = v);
});
beforeEach(() => {
  sb = fakeSupabase({ clients: [CLIENT] }, { unique: { clients: ["email"] } });
});

async function submit(body) {
  const res = await fetch(base + "/api/intake/foundation-score", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ vertical: "authority", payload: { goal: "typed by a stranger" }, operator_name: "Someone Else", business_name: "Other Co", ...body }),
  });
  const out = { status: res.status, body: await res.json() };
  await new Promise((r) => setTimeout(r, 30)); // the memory step runs after the answer
  return out;
}
const docs = () => sb.tables.client_documents || [];

test("a client on file is left exactly as it was", async () => {
  const r = await submit({ contact_email: "Owner@Client.test" });
  assert.equal(r.status, 200);
  assert.deepEqual(sb.tables.clients, [{ ...CLIENT }]);
});

test("their answers are saved for staff, and kept out of the client's memory", async () => {
  const r = await submit({ contact_email: CLIENT.email });
  assert.equal(sb.tables.foundation_scores.length, 1);
  assert.equal(sb.tables.foundation_scores[0].id, r.body.foundation_score_id);
  assert.equal(sb.tables.foundation_scores[0].client_id, CLIENT.id);
  assert.equal(docs().length, 0);
});

test("a new email still starts a founding pilot and its memory", async () => {
  const r = await submit({ contact_email: "new@person.test" });
  assert.equal(r.status, 200);
  const made = sb.tables.clients.find((c) => c.email === "new@person.test");
  assert.deepEqual(
    [made.operator_name, made.business_name, made.vertical, made.tier, made.monthly_price_usd, made.status],
    ["Someone Else", "Other Co", "authority", "founding", 99, "pilot"]
  );
  assert.equal(sb.tables.foundation_scores[0].client_id, made.id);
  assert.equal(docs().length, 1);
  assert.equal(docs()[0].client_id, made.id);
});

test("the reply doesn't say whether the email is a client's", async () => {
  const known = await submit({ contact_email: CLIENT.email });
  const fresh = await submit({ contact_email: "new@person.test" });
  assert.equal(known.status, fresh.status);
  assert.deepEqual(Object.keys(known.body).sort(), ["foundation_score_id", "ok"]);
  assert.deepEqual(Object.keys(fresh.body).sort(), ["foundation_score_id", "ok"]);
});

test("a new score from the form doesn't hide a delivered Transcript in the portal", async () => {
  sb.tables.foundation_scores = [
    { id: "fs-old", client_id: CLIENT.id, submitted_at: "2026-09-01T00:00:00Z", transcript_url: "https://files.test/t.pdf", transcript_delivered_at: "2026-09-03T00:00:00Z", pillar_scores: { brand_identity: 70 } },
    { id: "fs-new", client_id: CLIENT.id, submitted_at: "2026-12-01T00:00:00Z", transcript_url: null, transcript_delivered_at: null, pillar_scores: null },
  ];
  const me = await (await fetch(base + "/api/client/me")).json();
  assert.equal(me.transcript.transcript_url, "https://files.test/t.pdf");
  assert.equal(me.tier, "premium");

  // None delivered yet: the latest score, as before.
  sb.tables.foundation_scores.shift();
  const waiting = await (await fetch(base + "/api/client/me")).json();
  assert.equal(waiting.transcript.transcript_url, null);
});
