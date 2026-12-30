// The grader reads what the agent was given. No database, no network, no key.
//
//   node --test tests/grader-evidence.test.js

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const E = require("../utils/evaluator");
const { createOrchestrator } = require("../agents/orchestrator-factory");
const { judgeInput, scoreWorker, CASES } = require("../scripts/model-test");
const SPEC = require("../agents/evals/toj-principles.js");

const RESULT = { role: "closer", label: "The Closer", output: "Draft.", trace: [{ type: "tool_use", name: "look_up" }] };
const evidence = (over = {}) => ({ task: "Write to Dana.", results: [{ name: "look_up", text: "She packs every order." }], complete: true, ...over });

test("with evidence, the judge sees it and checks for unsupported facts", () => {
  const p = E.buildScoringPrompt(SPEC, RESULT, { client_id_present: true, evidence: evidence() });
  assert.match(p, /## Evidence: the task and what the agent's tools returned/);
  assert.match(p, /TASK: Write to Dana\.\nlook_up: She packs every order\./);
  assert.match(p, /- unsupported_facts: /);
  assert.ok(p.indexOf("## Evidence") < p.indexOf("## Agent output to score"));
});

test("cut evidence is shown, but nothing auto-fails on it; no evidence leaves the prompt as it was", () => {
  const cut = E.buildScoringPrompt(SPEC, RESULT, { evidence: evidence({ complete: false }) });
  assert.match(cut, /Some of the evidence isn't shown here/);
  assert.doesNotMatch(cut, /unsupported_facts/);
  for (const none of [undefined, null, evidence({ results: [] })]) {
    const p = E.buildScoringPrompt(SPEC, RESULT, { evidence: none });
    assert.doesNotMatch(p, /## Evidence|unsupported_facts/);
    assert.match(p, /look_up\n\n## Agent output to score/);
  }
});

// A tiny pack in a temp folder, with the API stubbed.
async function runPack({ toolOutput, serverTool = false }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pack-"));
  fs.mkdirSync(path.join(dir, "roles"));
  fs.mkdirSync(path.join(dir, "evals"));
  fs.writeFileSync(path.join(dir, "roles", "writer.js"), `module.exports = { id: "writer", label: "Writer", persona: "Write." };`);
  fs.writeFileSync(path.join(dir, "evals", "t.js"), `module.exports = { id: "t", namespace: "t", scoring: { threshold: 1 }, questions: [{ id: "q", prompt: "?", pass_signal: "y", fail_signal: "n" }], auto_fails: [] };`);
  const realFetch = globalThis.fetch;
  const realKey = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = "test-key";
  const judged = [];
  let agentCalls = 0;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const msg = (content, stop_reason) => ({ id: "m", type: "message", role: "assistant", model: "x", content, stop_reason, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });
    let out;
    if (!body.tools) {
      judged.push(body);
      const verdict = judged.length === 1 ? "FAIL" : "PASS";
      out = msg([{ type: "text", text: JSON.stringify({ scores: [], total: 2, verdict, biggest_miss: "m", retry_guidance: "g", auto_fail_hits: [] }) }], "end_turn");
    } else if (agentCalls++ % 2 === 0) {
      const extra = serverTool ? [{ type: "server_tool_use", id: "s1", name: "web_search", input: { query: "q" } }] : [];
      out = msg([...extra, { type: "tool_use", id: "t1", name: "look_up", input: {} }], "tool_use");
    } else {
      out = msg([{ type: "text", text: "The draft." }], "end_turn");
    }
    return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const pack = createOrchestrator({
      namespace: "t",
      baseDir: dir,
      tools: [{ type: "custom", name: "look_up", description: "d", input_schema: { type: "object", properties: {} }, run: async () => toolOutput, parse: (x) => x }],
    });
    return { result: await pack.runAgent({ role: "writer", task: "Write to Dana." }), judged };
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = realKey;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("a run hands the judge its own tool results, fresh each attempt, and keeps them out of the result", async () => {
  const { result, judged } = await runPack({ toolOutput: "SECRET-INTAKE-LINE" });
  assert.equal(result.eval_status, "passed_after_retry");
  assert.equal(judged.length, 2);
  for (const j of judged) {
    const p = j.messages[0].content;
    assert.equal(p.split("SECRET-INTAKE-LINE").length - 1, 1, "each attempt shows only its own look-ups");
    assert.match(p, /TASK: Write to Dana\.\n/, "the original task, not the judge's own retry notes");
    assert.match(p, /unsupported_facts/);
    assert.equal(j.max_tokens, E.JUDGE_MAX_TOKENS);
  }
  assert.ok(!JSON.stringify(result).includes("SECRET-INTAKE-LINE"));
});

test("a long result or a web search makes the evidence incomplete", async () => {
  const long = await runPack({ toolOutput: "x".repeat(9000) });
  assert.match(long.judged[0].messages[0].content, /isn't shown here/);
  const web = await runPack({ toolOutput: "short", serverTool: true });
  assert.match(web.judged[0].messages[0].content, /isn't shown here/);
});

test("the shared model test: cases are usable and the worker check counts what was found", () => {
  assert.deepEqual(CASES.judge.map((c) => c.expect).sort(), ["FAIL", "FAIL", "PASS"]);
  for (const c of CASES.judge) {
    const { result, context } = judgeInput(c);
    assert.match(E.buildScoringPrompt(SPEC, result, context), /unsupported_facts/);
  }
  const c = CASES.worker[0];
  for (const re of Object.values(c.find)) assert.match(c.prompt, new RegExp(re, "i"), "each planted problem is in the document");
  const s = scoreWorker(c, "Four payments of $1,250. Split is 60%. Northfield Media Group LLC signs.");
  assert.equal(s.found.length, 3);
  assert.deepEqual(s.missed, ["delivery days", '"up to" twelve events']);
  assert.deepEqual(scoreWorker(c, "Wow!").broke, ["exclamation mark"]);
});
