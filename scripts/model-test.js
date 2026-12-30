#!/usr/bin/env node
// The shared model test: the same made-up cases for every model, so a switch is
// decided by scores and not by a version number.
//
//   ANTHROPIC_API_KEY=... node scripts/model-test.js
//   ... --judges claude-haiku-4-5,claude-haiku-5-5 --workers claude-opus-4-8,claude-opus-5-5 --runs 3
//
// Judges read three drafts through the app's own grader (utils/evaluator.js):
// one good, one weak, one full of invented numbers. Right means the good one
// passes and the other two fail. Workers check a contract with five planted
// problems. Cases are in tests/model-cases/cases.json. Costs a few cents a run,
// sends no client data and changes nothing. Exits 1 if a call fails.

const { runScoredCheck } = require("../utils/evaluator");
const CASES = require("../tests/model-cases/cases.json");
const SPECS = { toj: require("../agents/evals/toj-principles.js") };

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const list = (s) => s.split(",").map((x) => x.trim()).filter(Boolean);

function judgeInput(c) {
  return {
    result: { role: "closer", label: "The Closer", output: c.output, trace: c.tools.map((name) => ({ type: "tool_use", name })) },
    context: {
      client_id_present: true,
      evidence: { task: c.evidence.task, results: c.evidence.results.map((text, i) => ({ name: c.tools[i] || c.tools[0], text })), complete: true },
    },
  };
}

function scoreWorker(c, text) {
  const has = (re) => new RegExp(re, "i").test(text);
  return {
    found: Object.entries(c.find).filter(([, re]) => has(re)).map(([k]) => k),
    missed: Object.entries(c.find).filter(([, re]) => !has(re)).map(([k]) => k),
    broke: Object.entries(c.avoid || {}).filter(([, re]) => has(re)).map(([k]) => k),
  };
}

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error("Set ANTHROPIC_API_KEY first.");
    process.exit(1);
  }
  const Anthropic = require("@anthropic-ai/sdk").default;
  const client = new Anthropic();
  const runs = Math.max(1, Number(arg("runs", "1")) || 1);
  let failedCalls = 0;

  console.log(`Judges (${CASES.judge.length} drafts, ${runs} run${runs === 1 ? "" : "s"} each)`);
  for (const model of list(arg("judges", "claude-haiku-4-5,claude-haiku-5-5"))) {
    let right = 0;
    const notes = [];
    for (let n = 0; n < runs; n++) {
      for (const c of CASES.judge) {
        const { result, context } = judgeInput(c);
        try {
          const v = await runScoredCheck(SPECS[c.pack], result, context, model);
          if (v.verdict === c.expect && v.auto_fail_triggered !== "evaluator_parse_error") right++;
          else notes.push(`${c.id}: ${v.verdict} ${v.total_score}${v.auto_fail_triggered ? ` (${v.auto_fail_triggered})` : ""}`);
        } catch (e) {
          failedCalls++;
          notes.push(`${c.id}: ${e.message}`);
        }
      }
    }
    console.log(`  ${model.padEnd(22)} ${right} of ${CASES.judge.length * runs} right${notes.length ? `  [${notes.join("; ")}]` : ""}`);
  }

  console.log(`\nWorkers (${CASES.worker.map((c) => c.id).join(", ")})`);
  for (const model of list(arg("workers", "claude-opus-4-8,claude-opus-5-5"))) {
    for (const c of CASES.worker) {
      for (let n = 0; n < runs; n++) {
        try {
          const resp = await client.messages.create({ model, max_tokens: 8000, thinking: { type: "adaptive" }, system: c.system, messages: [{ role: "user", content: c.prompt }] });
          const s = scoreWorker(c, resp.content.filter((b) => b.type === "text").map((b) => b.text).join("\n"));
          console.log(`  ${model.padEnd(22)} ${c.id}: ${s.found.length} of ${s.found.length + s.missed.length} found${s.missed.length ? `, missed ${s.missed.join(", ")}` : ""}${s.broke.length ? `, broke a rule: ${s.broke.join(", ")}` : ""} (${resp.usage.output_tokens} tokens out)`);
        } catch (e) {
          failedCalls++;
          console.log(`  ${model.padEnd(22)} ${c.id}: ${e.message}`);
        }
      }
    }
  }
  if (failedCalls) process.exit(1);
}

module.exports = { judgeInput, scoreWorker, CASES };
if (require.main === module) main();
