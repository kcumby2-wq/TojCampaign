// Orchestrator factory — one engine, many namespaces.
//
// Every "agent pack" (TOJ, Hooks, and future Certified Operator packs)
// gets its own orchestrator instance by passing its baseDir + tools:
//
//   const factory = require("./orchestrator-factory");
//   module.exports = factory.createOrchestrator({
//     namespace: "toj",
//     baseDir: __dirname,        // scans roles/ and skills/ under this dir
//     tools: [...],              // betaTool() definitions, optionally wrapped
//   });                          //   with roster / clientBound / clientOwned
//
// `tools` may also be a function (ctx) => [...] that builds tools for one run
// — used by packs whose tools must be bound to the run's scope (see
// agents/campaign). ctx = { role, client_id, scope }.
//
// Roles live in <baseDir>/roles/*.js; skills in <baseDir>/skills/*.md.
// Each role: { id, label, tagline, skills: [], persona, model?, tools?,
//              max_tokens?, max_iterations? }
//   tools — optional allow-list of tool names. A role that lists tools gets
//           only those; a role without the list gets every tool the run allows.
//   max_tokens / max_iterations — optional per-role overrides of the
//           defaults below (8000 / 20), for roles that write long output.
//   cross_client — true for a cross-roster report role: in an unscoped run it
//           may read any client it lists (see agents/tool-scope.js).
// System prompt = persona + "\n\n---\n\n" + skill contents joined.
//
// Server tools (web_search, web_fetch) can sit in a pack's tool list as plain
// objects; the API runs them. A long server-tool turn can come back with
// stop_reason "pause_turn" — the runner is told to continue it.
//
// attachments — optional array of content blocks (images) sent with the task
// in the first user message (agents/studio-brief: the photos and video stills
// someone attached). Never stored; they live only for the run.
//
// evalView — optional (agentResult, { role, client_id, scope }) => agentResult.
// What the judge scores, when the agent's work is more than its final text
// (agents/studio: the kit it staged). The run still returns the agent's own
// result; only the eval sees the view.
//
// Evidence — what the agent's own tools returned is kept for the judge
// (utils/evaluator.js), so it can tell a real figure from an invented one. It
// goes to the judge only: never in the run's result, never stored. A pack with
// its own evalView shows the judge its sources itself.
//
// Which tools a run gets is decided per run (agents/tool-scope.js): a run
// scoped to one client can only read that client; an unscoped run gets the
// cross-client listings and no per-client reads.

const fs = require("fs");
const path = require("path");
const Anthropic = require("@anthropic-ai/sdk").default;
const { evaluate } = require("../utils/evaluator");
const { resolveTools, toolName } = require("./tool-scope");

const DEFAULT_MODEL = "claude-opus-4-8";
const MAX_ITERATIONS = 20;
const MAX_EVAL_RETRIES = 3;
const MAX_TOKENS = 8000;
const MAX_PAUSE_CONTINUES = 4;
const EVIDENCE_PER_RESULT = 8000; // characters
const EVIDENCE_TOTAL = 40000;

// Tool results come back as a string, or as content blocks.
function resultText(r) {
  if (typeof r === "string") return r;
  if (Array.isArray(r)) return r.map((b) => (b && b.type === "text" ? b.text : `[${(b && b.type) || "block"}]`)).join("\n");
  return JSON.stringify(r) || "";
}

// The run's tools, each noting what it returned. `complete` turns false when
// anything had to be cut.
function withEvidence(runTools, evidence) {
  return runTools.map((t) => {
    if (typeof t.run !== "function") return t;
    return {
      ...t,
      run: async (...args) => {
        const out = await t.run(...args);
        const text = resultText(out);
        const used = evidence.results.reduce((n, r) => n + r.text.length, 0);
        const room = Math.max(0, Math.min(EVIDENCE_PER_RESULT, EVIDENCE_TOTAL - used));
        if (text.length > room || (Array.isArray(out) && out.some((b) => b && b.type !== "text"))) evidence.complete = false;
        evidence.results.push({ name: t.name, text: text.slice(0, room) });
        return out;
      },
    };
  });
}

function loadDir(dir, matcher, mapper) {
  if (!fs.existsSync(dir)) return {};
  const out = {};
  for (const file of fs.readdirSync(dir)) {
    if (!matcher(file)) continue;
    const [id, value] = mapper(file, dir);
    if (id) out[id] = value;
  }
  return out;
}

function createOrchestrator({ namespace, baseDir, tools, defaultModel = DEFAULT_MODEL, evalView = null }) {
  const ROLES = loadDir(
    path.join(baseDir, "roles"),
    (f) => f.endsWith(".js"),
    (f, d) => {
      const role = require(path.join(d, f));
      return [role && role.id, role];
    }
  );
  const SKILLS = loadDir(
    path.join(baseDir, "skills"),
    (f) => f.endsWith(".md"),
    (f, d) => [path.basename(f, ".md"), fs.readFileSync(path.join(d, f), "utf8")]
  );

  // Load the eval spec for this namespace (if present)
  let EVAL_SPEC = null;
  const evalsDir = path.join(baseDir, "evals");
  if (fs.existsSync(evalsDir)) {
    for (const f of fs.readdirSync(evalsDir)) {
      if (!f.endsWith(".js")) continue;
      const spec = require(path.join(evalsDir, f));
      if (spec && spec.namespace === namespace) {
        EVAL_SPEC = spec;
        break;
      }
    }
  }

  // A role's allow-list should only name tools the pack has.
  if (Array.isArray(tools)) {
    const known = new Set(tools.map(toolName));
    for (const r of Object.values(ROLES)) {
      for (const name of r.tools || []) {
        if (!known.has(name)) console.warn(`[${namespace}] role ${r.id} lists unknown tool "${name}"`);
      }
    }
  }

  // The tools one run gets: built for the run, scoped to its client, then
  // narrowed to the role's allow-list.
  function toolsForRun(role, { client_id = null, scope = null } = {}) {
    const cfg = ROLES[role];
    if (!cfg) throw new Error(`unknown_role:${role}`);
    const entries = typeof tools === "function" ? tools({ role, client_id, scope }) : tools;
    let runTools = resolveTools(entries || [], { client_id, cross_client: !!cfg.cross_client });
    if (Array.isArray(cfg.tools)) {
      const allow = new Set(cfg.tools);
      runTools = runTools.filter((t) => allow.has(t.name));
    }
    return runTools;
  }

  console.log(
    `[${namespace}] loaded ${Object.keys(ROLES).length} roles, ${Object.keys(SKILLS).length} skills${EVAL_SPEC ? `, eval spec "${EVAL_SPEC.id}"` : ", no eval spec"}`
  );

  function buildSystemPrompt(role) {
    const skillBlocks = (role.skills || []).map((id) => SKILLS[id]).filter(Boolean);
    if (skillBlocks.length === 0) return role.persona;
    return role.persona + "\n\n---\n\n# Available skills\n\n" + skillBlocks.join("\n\n---\n\n");
  }

  // Single agent invocation (no eval loop) — internal.
  async function _invokeAgentOnce({ role, task, client_id, scope, attachments, evidence = null }) {
    const cfg = ROLES[role];
    const plainTools = toolsForRun(role, { client_id, scope });
    const runTools = evidence ? withEvidence(plainTools, evidence) : plainTools;
    const client = new Anthropic();
    const userMessage = client_id
      ? `Client scope: ${client_id}\n\nTask:\n${task}`
      : task;

    // A tool can stop the run (scope.control.stop(why)): it aborts this
    // attempt's signal (control.abort is this attempt's, a retry's too), so
    // the request the runner would send next (the tool's result, and
    // everything read before it) never goes.
    const abort = new AbortController();
    const control = scope && scope.control;
    if (control) {
      control.abort = () => abort.abort();
      if (!control.stopsAbort) {
        const own = typeof control.stop === "function" ? control.stop : null;
        control.stop = (why) => {
          control.stopped = control.stopped || why;
          if (own) own(why);
          if (typeof control.abort === "function") control.abort();
        };
        control.stopsAbort = true;
      }
      if (control.stopped) abort.abort();
    }
    const stoppedResult = (usage) => ({
      role,
      label: cfg.label,
      output: `Stopped: ${control.stopped}.`,
      trace: [],
      stop_reason: "stopped",
      usage: usage || null,
    });
    if (control && control.stopped) return stoppedResult();
    const runner = client.beta.messages.toolRunner({
      model: cfg.model || defaultModel,
      max_tokens: cfg.max_tokens || MAX_TOKENS,
      system: buildSystemPrompt(cfg),
      tools: runTools,
      messages: [
        {
          role: "user",
          content: attachments && attachments.length ? [{ type: "text", text: userMessage }, ...attachments] : userMessage,
        },
      ],
      thinking: { type: "adaptive" },
      max_iterations: cfg.max_iterations || MAX_ITERATIONS,
    }, { signal: abort.signal });

    const trace = [];
    let final = null;
    let pauses = 0;
    // A tool can stop the run (scope.control.stopped: a reason): the loop
    // ends at the next message, and nothing more is asked of the model.
    const stoppedNow = () => !!(scope && scope.control && scope.control.stopped);
    try {
    for await (const message of runner) {
      for (const block of message.content) {
        if (block.type === "text") trace.push({ type: "text", text: block.text });
        else if (block.type === "tool_use")
          trace.push({ type: "tool_use", name: block.name, input: block.input });
        else if (block.type === "server_tool_use")
          trace.push({ type: "tool_use", name: block.name, input: block.input, server: true });
      }
      // A server tool (web search / fetch) ran long: send the turn back so
      // the API continues it, instead of ending the run mid-thought.
      if (message.stop_reason === "pause_turn" && pauses < MAX_PAUSE_CONTINUES) {
        pauses++;
        runner.pushMessages({ role: message.role, content: message.content });
        continue;
      }
      if (message.stop_reason === "end_turn") final = message;
      if (stoppedNow()) {
        final = { content: [{ type: "text", text: `Stopped: ${scope.control.stopped}.` }], stop_reason: "stopped", usage: message.usage };
        break;
      }
    }
    } catch (e) {
      // The request after a stop was aborted before it went: stopped.
      if (!stoppedNow()) throw e;
      return { ...stoppedResult(), trace };
    }
    if (stoppedNow() && (!final || final.stop_reason !== "stopped")) return { ...stoppedResult(final && final.usage), trace };
    if (!final) final = await runner.done();

    const finalText = final.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n\n");

    return {
      role,
      label: cfg.label,
      output: finalText,
      trace,
      stop_reason: final.stop_reason,
      usage: final.usage,
    };
  }

  // Public runAgent — wraps _invokeAgentOnce with the eval retry loop.
  async function runAgent({ role, task, client_id = null, scope = null, attachments = null }) {
    const cfg = ROLES[role];
    if (!cfg) throw new Error(`unknown_role:${role}`);
    if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY not set");

    const evalHistory = [];
    let currentTask = task;
    let attempt = 0;
    let lastResult = null;
    let lastEval = null;

    const stoppedRun = () => !!(scope && scope.control && scope.control.stopped);
    // Asked again before anything more goes to a model (the judge, a retry):
    // whether the run may still go on (scope.recheckRun: null, or why not).
    const stillGoing = async () => {
      if (!stoppedRun() && scope && typeof scope.recheckRun === "function") {
        const why = await scope.recheckRun();
        if (why && scope.control) scope.control.stopped = scope.control.stopped || why;
      }
      return !stoppedRun();
    };
    const stoppedOut = () => ({ namespace, ...(lastResult || { role, label: cfg.label, output: `Stopped: ${scope.control.stopped}.`, trace: [], stop_reason: "stopped", usage: null }), skills_loaded: cfg.skills || [], eval_status: "stopped", retry_count: Math.max(0, attempt - 1), eval_history: evalHistory });
    while (attempt < MAX_EVAL_RETRIES) {
      attempt++;
      if (attempt > 1 && !(await stillGoing())) return stoppedOut();
      const evidence = EVAL_SPEC && !evalView ? { task, results: [], complete: !(attachments && attachments.length) } : null;
      lastResult = await _invokeAgentOnce({ role, task: currentTask, client_id, scope, attachments, evidence });
      // Web results stay with the API, so the judge can't check against them.
      if (evidence && (lastResult.trace || []).some((t) => t.server)) evidence.complete = false;
      // Stopped by a tool: no judge reads it, and no retry.
      if (stoppedRun()) {
        return { namespace, ...lastResult, skills_loaded: cfg.skills || [], eval_status: "stopped", retry_count: attempt - 1, eval_history: evalHistory };
      }

      // If no eval spec, ship immediately
      if (!EVAL_SPEC) {
        return {
          namespace,
          ...lastResult,
          skills_loaded: cfg.skills || [],
          eval_status: "not_run",
          retry_count: 0,
          eval_history: [],
        };
      }

      // Merge in per-role eval_additions if the role defines any — lets
      // roles append role-specific questions to the shared namespace spec
      // without forking the whole eval file. Recomputed per invocation so a
      // role edit doesn't require a server restart in dev.
      const roleSpec = (cfg.eval_additions && cfg.eval_additions.length)
        ? { ...EVAL_SPEC, questions: [...EVAL_SPEC.questions, ...cfg.eval_additions] }
        : EVAL_SPEC;

      // The judge reads what the run handed back: only while it may go on.
      if (!(await stillGoing())) return stoppedOut();
      const judged = evalView ? evalView(lastResult, { role, client_id, scope }) : lastResult;
      lastEval = await evaluate(roleSpec, judged, {
        client_id_present: !!client_id,
        evidence,
      });
      evalHistory.push({
        attempt,
        verdict: lastEval.verdict,
        total_score: lastEval.total_score,
        biggest_miss: lastEval.biggest_miss,
        auto_fail_triggered: lastEval.auto_fail_triggered,
        evaluator_model: lastEval.evaluator_model,
      });

      console.log(
        `[${namespace}] eval attempt ${attempt}: ${lastEval.verdict} score=${lastEval.total_score}${lastEval.auto_fail_triggered ? ` autofail=${lastEval.auto_fail_triggered}` : ""}`
      );

      if (lastEval.verdict === "PASS") {
        return {
          namespace,
          ...lastResult,
          skills_loaded: cfg.skills || [],
          eval_status: attempt === 1 ? "passed" : "passed_after_retry",
          retry_count: attempt - 1,
          eval_history: evalHistory,
          eval_summary: `Score ${lastEval.total_score}, passed on attempt ${attempt}`,
          eval_biggest_miss: null,
        };
      }

      // Failed — append retry guidance for next attempt
      currentTask = `${task}\n\n---\n\nPRIOR ATTEMPT FAILED EVAL. Retry guidance from the judge:\n"${lastEval.retry_guidance}"\n\nBiggest miss: "${lastEval.biggest_miss}"\n\nProduce a new attempt that fixes these specific issues.`;
    }

    // Exhausted retries — return the last attempt with eval history so the
    // human can see what happened. Option B: land in Waiting with the story.
    return {
      namespace,
      ...lastResult,
      skills_loaded: cfg.skills || [],
      eval_status: "failed_after_retries",
      retry_count: MAX_EVAL_RETRIES,
      eval_history: evalHistory,
      eval_summary: `Failed after ${MAX_EVAL_RETRIES} attempts. Best score: ${Math.max(...evalHistory.map((h) => h.total_score || 0))}. Landed in Waiting for human review.`,
      eval_biggest_miss: lastEval?.biggest_miss || "unknown",
    };
  }

  function listRoles() {
    return Object.values(ROLES).map((r) => ({
      id: r.id,
      label: r.label,
      tagline: r.tagline || "",
      skills: r.skills || [],
    }));
  }

  function listSkills() {
    return Object.keys(SKILLS).map((id) => ({ id }));
  }

  return { namespace, runAgent, listRoles, listSkills, toolsForRun, ROLES, SKILLS };
}

module.exports = { createOrchestrator };
