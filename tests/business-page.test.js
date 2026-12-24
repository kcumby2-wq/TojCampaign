// The Business page, the two home page forms, visitor counting, and the alert
// that tells staff a request came in.
//
//   node --test tests/business-page.test.js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
process.env.ADMIN_EMAILS = "owner@toj.test";
const mailer = require("../utils/mailer");
const push = require("../utils/push");
const router = require("../routes/onboarding");
const PUB = path.join(__dirname, "..", "public");
const read = (f) => fs.readFileSync(path.join(PUB, f), "utf8");
const pages = fs.readdirSync(PUB).filter((f) => f.endsWith(".html"));

test("no form on the public pages says it worked without sending anything", () => {
  for (const f of pages) assert.doesNotMatch(read(f), /onsubmit="event\.preventDefault\(\);/, f);
  assert.match(read("index.html"), /<form data-letter>/);
  assert.match(read("index.html"), /id="ideas-form" data-ideas/);
  assert.match(read("letters.html"), /<form id="sub" data-letter>/);
  const js = read("js/home-forms.js");
  assert.match(js, /post\("\/api\/waitlist"/);
  assert.match(js, /post\("\/api\/onboarding"/);
});

test("no old launch date is left on a public page", () => {
  for (const f of pages) assert.doesNotMatch(read(f), /August 2026|launches in August|opens in August/, f);
});

test("the Business page shows the approved prices and saves as TOJ's own request", () => {
  const h = read("business.html");
  for (const p of ["$499", "$999", "$1,200 a month"]) assert.ok(h.includes(p), p);
  assert.match(h, /within 30 days/);
  assert.match(read("js/business.js"), /audience: "business", branch: "trail-of-joy", intake_version: "business-v1"/);
  const v = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "vercel.json"), "utf8"));
  assert.ok(v.redirects.some((r) => r.source === "/business" && r.destination === "/business.html"));
  const text = h.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").toLowerCase();
  for (const w of ["elite", "guaranteed", "next-level", "unlock", "transform", "supercharge", "game-changing"]) assert.ok(!text.includes(w), w);
});

test("visits are counted on public pages only, never where the link is private", () => {
  for (const f of ["index.html", "business.html", "intake.html", "brand-pulse.html", "authority.html"]) assert.match(read(f), /\/js\/count\.js/, f);
  for (const f of ["consent.html", "parent-approval.html", "film-review.html", "my-films.html", "client.html", "athlete-intake.html", "login.html"]) assert.doesNotMatch(read(f), /count\.js|_vercel\/insights/, f);
  assert.match(read("js/count.js"), /globalPrivacyControl === true/);
  assert.match(read("privacy.html"), /Visit counts/);
});

test("the site map lists only pages that exist and may be indexed", () => {
  const urls = [...read("sitemap.xml").matchAll(/<loc>https:\/\/www\.tojcampaign\.com\/([^<]*)<\/loc>/g)].map((m) => m[1] || "index.html");
  assert.ok(urls.includes("business.html"));
  for (const u of urls) assert.doesNotMatch(read(u), /noindex/, u);
});

test("staff hear about TOJ's own requests, and nothing else", async () => {
  const mails = [];
  mailer.setSender(async (m) => { mails.push(m); return { sent: true }; });
  const pushes = [];
  push.setSender && push.setSender(async (...a) => { pushes.push(a); });
  const row = { id: "r1", audience: "business", branch: "trail-of-joy", intake_version: "business-v1", is_minor: false, contact_email: "a@b.test", payload: { what_slips: "Calls", contact_name: "Pat" } };
  assert.equal(router._alertStaff(row), true);
  assert.equal(router._alertStaff({ ...row, audience: "athlete", branch: "subject-report" }), false);
  assert.equal(router._alertStaff({ ...row, is_minor: true }), false);
  assert.equal(router._alertStaff({ ...row, intake_version: "v1" }), false);
  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0].to, ["owner@toj.test"]);
  assert.match(mails[0].text, /what slips: Calls/);
  for (let i = 0; i < 25; i++) router._alertStaff(row);
  assert.equal(mails.length, 20, "at most 20 an hour");
  mailer.setSender(null);
});
