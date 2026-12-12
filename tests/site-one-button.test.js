// The TOJ site's main button (ASK-15, ASK-16): one Foundation Score button
// with its price, going to the Jotform intake, and no placeholder team cards.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const JOTFORM = "https://form.jotform.com/263187140639057";
const read = (name) => fs.readFileSync(path.join(__dirname, "..", "public", name), "utf8");
const PAGES = ["index.html", "authority.html", "nonprofit.html", "personal-brand.html",
  "how-we-work.html", "mission.html", "sample-transcript.html", "team.html", "foundation-score.html"];

test("no public page sends visitors to the old site intakes", () => {
  for (const page of PAGES) {
    assert.doesNotMatch(read(page), /href="\/foundation-score(-[a-z-]+)?\.html"/, page);
  }
});

test("the homepage hero has one main button, priced, to the Jotform intake", () => {
  const html = read("index.html");
  const hero = html.slice(html.indexOf('<section class="hero"'), html.indexOf("</section>", html.indexOf('<section class="hero"')));
  const buttons = hero.match(/class="btn score-btn"/g) || [];
  assert.strictEqual(buttons.length, 1);
  assert.ok(hero.includes(`href="${JOTFORM}" class="btn score-btn">Get your Foundation Score, $10.99`));
  for (const price of ["$10.99", "$999", "$1,000", "$250 a month"]) assert.ok(hero.includes(price), price);
  assert.doesNotMatch(hero, /by proposal/);
  assert.doesNotMatch(hero, /intake\.html|ideas-modal/);
});

test("the team page shows no placeholder cards", () => {
  const html = read("team.html");
  const cards = html.match(/<article class="principal[^"]*"[^>]*>[\s\S]*?<\/article>/g) || [];
  for (const card of cards) {
    if (card.includes("[Name]")) assert.match(card, /^<article class="principal [a-z]+" hidden>/);
  }
  assert.ok(cards.some((c) => !/ hidden>/.test(c.split("\n")[0])), "at least one card still shows");
});
