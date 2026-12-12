// The kit agent: turns a workspace's intake into a campaign kit (plan,
// message, channels, a week-by-week calendar with drafts, a checklist, the
// numbers to watch, what the TOJ agents can take on). Each kit is a draft
// until Kyron approves it; nothing in it is sent or posted by the agent.
//
//   KIT_MODEL / ANTHROPIC_API_KEY   as the other TOJ agents (utils/os-ai.js)
//
// The model sees the intake (contacts already removed) and the workspace's
// counts, never a name of an athlete or anyone's contact details. What comes
// back is cut to size and checked: banned words, promises, contacts.

"use strict";

const O = require("./os");
const W = require("./workspaces");

const DEFAULT_MODEL = "claude-opus-4-8"; // agents/orchestrator-factory.js
let caller = null; // tests

function configured() {
  return !!caller || !!String(process.env.ANTHROPIC_API_KEY || "").trim();
}
function modelName() {
  return caller ? "test" : process.env.KIT_MODEL || process.env.OS_MODEL || DEFAULT_MODEL;
}
async function callModel({ system, prompt, maxTokens }) {
  if (caller) return caller({ system, prompt, maxTokens });
  if (!configured()) throw Object.assign(new Error("ai_not_configured"), { code: "ai_not_configured" });
  const Anthropic = require("@anthropic-ai/sdk");
  const client = new Anthropic();
  const msg = await client.messages.create({ model: modelName(), max_tokens: maxTokens, system, messages: [{ role: "user", content: prompt }] });
  return (msg.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
}
function parseJson(text) {
  const s = String(text || "");
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b <= a) throw Object.assign(new Error("no_json_in_reply"), { code: "bad_reply" });
  try {
    return JSON.parse(s.slice(a, b + 1));
  } catch (e) {
    throw Object.assign(new Error("reply_not_json"), { code: "bad_reply" });
  }
}

// ── The kit's shape ─────────────────────────────────────────────────────
const SECTIONS = Object.freeze({
  overview: { label: "The plan", keys: ["summary", "goal", "audience", "offer"] },
  message: { label: "The message", keys: ["message"] },
  channels: { label: "Channels", keys: ["channels"] },
  calendar: { label: "Week by week", keys: ["calendar"] },
  checklist: { label: "Checklist", keys: ["checklist"] },
  assets: { label: "What to gather", keys: ["assets"] },
  kpis: { label: "Numbers to watch", keys: ["kpis"] },
  agents: { label: "What the agents take on", keys: ["agents"] },
  risks: { label: "Watch-outs", keys: ["risks"] },
  questions: { label: "Open questions", keys: ["questions"] },
});
const str = (v, max) => W.scrub(W.clean(v, max));
const list = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);
const int = (v, lo, hi) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
};
// Keep the known keys, cut to size. A draft keeps its line breaks.
function normalize(k) {
  const x = k && typeof k === "object" ? k : {};
  const draft = (v) => W.scrub(String(v == null ? "" : v).replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, 900));
  return {
    summary: str(x.summary, 700),
    goal: str(x.goal, 300),
    audience: str(x.audience, 500),
    offer: str(x.offer, 500),
    message: {
      headline: str(x.message && x.message.headline, 140),
      points: list(x.message && x.message.points, 5).map((p) => str(p, 220)).filter(Boolean),
    },
    channels: list(x.channels, 6).map((c) => ({ name: str(c && c.name, 60), why: str(c && c.why, 240), cadence: str(c && c.cadence, 100) })).filter((c) => c.name),
    calendar: list(x.calendar, 8).map((w, i) => ({
      week: int(w && w.week, 1, 12) || i + 1,
      focus: str(w && w.focus, 200),
      pieces: list(w && w.pieces, 5).map((p) => ({ channel: str(p && p.channel, 40), what: str(p && p.what, 160), draft: draft(p && p.draft) })).filter((p) => p.what),
    })).filter((w) => w.focus || w.pieces.length),
    checklist: list(x.checklist, 20).map((c) => ({ step: str(c && c.step, 220), who: str(c && c.who, 40) || "You", week: int(c && c.week, 1, 12) })).filter((c) => c.step),
    assets: list(x.assets, 12).map((a) => str(a, 200)).filter(Boolean),
    kpis: list(x.kpis, 8).map((m) => ({ name: str(m && m.name, 80), target: str(m && m.target, 100), how: str(m && m.how, 200) })).filter((m) => m.name),
    agents: list(x.agents, 6).map((a) => ({ name: str(a && a.name, 60), does: str(a && a.does, 240), approval: str(a && a.approval, 160) })).filter((a) => a.name),
    risks: list(x.risks, 8).map((r) => str(r, 240)).filter(Boolean),
    questions: list(x.questions, 8).map((q) => str(q, 240)).filter(Boolean),
  };
}

// Every piece of text in a kit, with where it sits, for the checks.
function texts(kit) {
  const out = [];
  const walk = (v, where) => {
    if (typeof v === "string") out.push([where, v]);
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, where + "[" + i + "]"));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, where ? where + "." + k : k);
  };
  walk(kit, "");
  return out;
}
const PROMISE_RE = /\b(guarantee[ds]?|guaranteed|we promise|you will (?:get|be) (?:recruited|signed|offered|ranked)|scholarship offers? for|d1 offers?)\b/i;
// What the server's check finds, for Kyron to see before he approves.
function check(kit) {
  const issues = [];
  for (const [where, t] of texts(kit)) {
    const words = O.bannedIn(t);
    if (words.length) issues.push({ where, kind: "banned_word", words });
    if (PROMISE_RE.test(t)) issues.push({ where, kind: "promise" });
    if (/\[contact removed\]/.test(t)) issues.push({ where, kind: "contact_removed" });
  }
  return issues.slice(0, 40);
}

// ── The prompts ─────────────────────────────────────────────────────────
function rules(ws, answers) {
  return `You build campaign kits for TOJ (Trail of Joy Management Group), for the people running each campaign. Your kit is a draft: Kyron reviews it, and the person running the campaign sends or posts anything themselves.

Rules (they override everything else):
- Use only facts the intake and the counts give you. Never invent a number, a result, a date, a price, a client, a testimonial, a quote or a ranking. When the intake doesn't say, write "Not in the intake" or put it under open questions.
- Never promise offers, scholarships, rankings, exposure, placement, or any result. Describe what the campaign does, not what it guarantees.
- Never name a minor, and never ask for a minor's name. Athletes appear as counts or roles.${answers.minors === "yes" || answers.minors === "not sure" ? " This campaign involves athletes under 18: any film, photo or name needs a parent's written OK first, and the checklist says so." : ""}
- No email addresses or phone numbers in the kit.
- Public drafts (posts, emails, texts) carry only this campaign's own name (${ws.name}). Never name TOJ, Trail of Joy, Subject Medias, Subject Report or any other partner in a public draft unless the intake says to.
- If the campaign raises money, say who keeps what only as the intake states it; never invent a split or a fee.
- Banned words, in any form: ${O.BANNED_WORDS.join(", ")}.
- Plain, specific US English. Numbers over adjectives. Short sentences. Drafts are ready to use: real words, no placeholders except [date] or [link] where the intake has none.
- Reply with one JSON object only.`;
}
const SHAPE = `{
  "summary": "the campaign in 3 to 4 sentences",
  "goal": "the goal with its number and date, as the intake gives it",
  "audience": "who it is for",
  "offer": "what is offered, with price if the intake gives one",
  "message": { "headline": "one line", "points": ["3 to 5 reasons, each one sentence"] },
  "channels": [{ "name": "Instagram", "why": "why this channel for this audience", "cadence": "3 posts a week" }],
  "calendar": [{ "week": 1, "focus": "what this week is for", "pieces": [{ "channel": "Instagram", "what": "the piece in a few words", "draft": "the post, email or text, ready to use" }] }],
  "checklist": [{ "step": "a concrete step", "who": "You | Kyron | TOJ agents", "week": 1 }],
  "assets": ["what to gather: film, photos, logo, list"],
  "kpis": [{ "name": "registrations", "target": "from the intake, or 'set with Kyron'", "how": "where the number comes from" }],
  "agents": [{ "name": "a TOJ agent role", "does": "what it would do each week", "approval": "who approves before anything goes out" }],
  "risks": ["what could go wrong, and the fix"],
  "questions": ["what the intake left open"]
}`;
function factsLine(facts) {
  if (!facts || !Object.keys(facts).length) return "Counts from the app: none for this workspace.";
  return "Counts from the app (use them, don't add to them):\n" + JSON.stringify(facts).slice(0, 4000);
}
function answersBlock(answers) {
  return W.INTAKE.filter((f) => answers[f.key]).map((f) => `${f.label}\n${W.scrub(answers[f.key])}`).join("\n\n");
}
function kitPrompt(ws, answers, facts) {
  return `Workspace: ${ws.name} (${W.KINDS[ws.kind] || ws.kind}).

The intake:
${answersBlock(answers)}

${factsLine(facts)}

Build the campaign kit. 4 to 6 weeks in the calendar, 2 to 4 pieces a week, each with a ready draft. 8 to 15 checklist steps. Reply with JSON in exactly this shape:
${SHAPE}`;
}
function sectionPrompt(ws, answers, facts, kit, section, ask) {
  const keys = SECTIONS[section].keys;
  const current = {};
  for (const k of keys) current[k] = kit[k];
  return `Workspace: ${ws.name} (${W.KINDS[ws.kind] || ws.kind}).

The intake:
${answersBlock(answers)}

${factsLine(facts)}

The kit's other sections stay as they are. Rewrite only "${SECTIONS[section].label}" (keys: ${keys.join(", ")}).
Its current version:
${JSON.stringify(current).slice(0, 12000)}

What to change: ${W.scrub(W.clean(ask, 400)) || "Make it sharper and more specific to the intake."}

Reply with one JSON object holding only the keys ${keys.join(", ")}, in the same shape as now.`;
}

// A whole kit from the intake.
async function draftKit(ws, answers, facts) {
  const raw = parseJson(await callModel({ system: rules(ws, answers), prompt: kitPrompt(ws, answers, facts), maxTokens: 12000 }));
  const kit = normalize(raw);
  return { kit, issues: check(kit), model: modelName() };
}
// One section again; the rest of the kit as it was.
async function redoSection(ws, answers, facts, kit, section, ask) {
  if (!SECTIONS[section]) throw Object.assign(new Error("invalid_section"), { code: "invalid_section" });
  const raw = parseJson(await callModel({ system: rules(ws, answers), prompt: sectionPrompt(ws, answers, facts, kit, section, ask), maxTokens: 8000 }));
  const merged = { ...kit };
  for (const k of SECTIONS[section].keys) if (raw[k] !== undefined) merged[k] = raw[k];
  const next = normalize(merged);
  return { kit: next, issues: check(next), model: modelName() };
}

module.exports = { SECTIONS, configured, normalize, check, draftKit, redoSection, _setCaller: (fn) => { caller = fn; } };
