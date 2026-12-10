import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { OpenAIResponsesProvider, OPENAI_MODEL } from "../src/openai-responses-provider.ts";
import { OllamaCoverageIntentSelector, type OllamaInferenceMeasurement } from "../src/ollama-selector.ts";
import type { ConversationProvider } from "../src/ports/conversation-inference.ts";
import { coreFixture } from "./care-plus-benchmark-core.ts";
import { benchmarkSha256, interpretRequest, isDisclosedScenario, LANE, readConversationCorpus, MAX_OUTPUT_TOKENS, normalized,
  proposalOf, TIMEOUT_MS, type Scenario, type Turn } from "./care-plus-benchmark-schema.ts";
import { CORE_SERVICE_CODE } from "../src/infrastructure/core-gateway.ts";
import { RAW_DIAGNOSTIC_EVIDENCE_DISABLED, rejectRawDiagnosticEvidence, requireSanitizedEvaluation } from "./care-plus-diagnostic-evidence.ts";
import { initializePilot } from "./care-plus-paid-control.ts";
import type { CommercialAttempt } from "../src/infrastructure/structured-inference.ts";
import { numericFacts, progressCounts, replyScriptMatches } from "./v06-scoring.ts";

type Measurement = {
  inputTokens: number | null; cachedTokens: number | null; outputTokens: number | null; reasoningTokens: number | null;
  cacheWrittenTokens?: number | null; providerRequestId?: string | null; reportedCostUsd?: null;
  requestLatencyMs?: number; inferenceStage?: CommercialAttempt["stage"];
  estimatedUsd: number | null; reservedUsd: number | null; returnedModel: string | null; modelDigest: string | null;
  transportOutcome: string | null;
};
const emptyMeasurement: Measurement = {
  inputTokens: null, cachedTokens: null, outputTokens: null, reasoningTokens: null,
  estimatedUsd: null, reservedUsd: null, returnedModel: null, modelDigest: null, transportOutcome: null
};

type Candidate = {
  provider: ConversationProvider;
  measure?: () => Measurement;
  stopReason?: () => string | undefined;
};
type ApplyOptions = {
  candidate: Candidate; runId: string; signal: AbortSignal; smoke: boolean; emit: (event: object) => void;
};

type Match = { intent: boolean; tool: boolean; argument: boolean };
/** Default diagnostic: enumerations, booleans and no untrusted text, so it is safe for stdout and ordinary result logs. */
function safeDiagnostic(comparison: "exact-code" | "normalized-search", expected: NonNullable<Turn["proposal"]>,
  proposed: ReturnType<typeof proposalOf>, match: Match, dispatchOk: boolean) {
  return { comparison, proposalValid: proposed !== undefined, match,
    argumentIdentical: proposed !== undefined && proposed.argument === expected.argument, applicationDispatchOk: dispatchOk };
}

function totalUsage(attempts: readonly Measurement[]) {
  const sum = (key: keyof Pick<Measurement, "inputTokens" | "cachedTokens" | "outputTokens" | "reasoningTokens" |
    "estimatedUsd" | "reservedUsd">) => {
    const known = attempts.flatMap((attempt) => attempt[key] === null ? [] : [attempt[key]]);
    return { total: known.length ? known.reduce((total, value) => total + value, 0) : null,
      observed: known.length, missing: attempts.length - known.length };
  };
  return { input: sum("inputTokens"), cached: sum("cachedTokens"), output: sum("outputTokens"),
    reasoning: sum("reasoningTokens"), estimatedUsd: sum("estimatedUsd"), reservedUsd: sum("reservedUsd") };
}

export async function runBenchmark(scenarios: readonly Scenario[], options: ApplyOptions) {
  if ("evidence" in options) rejectRawDiagnosticEvidence();
  const { candidate, runId, signal, smoke, emit } = options;
  const turns = scenarios.flatMap(({ turns }) => turns);
  const plan = { scenarios: scenarios.length, turns: turns.length,
    required: turns.filter(({ expected }) => expected.dispatch !== null).length,
    facts: turns.filter(({ expected }) => expected.dispatch !== null && expected.code.endsWith("_RESULT")).length };
  const progress = { scenarios: 0, turns: 0, required: 0, facts: 0 };
  const runAttempts: Measurement[] = [];
  let finished = 0;
  let stopped: string | undefined;
  let digest: string | null = null;
  let appPasses = 0;
  let unauthorized = 0;
  let unexpected = 0;
  let optional = 0;
  let factsPassed = 0;
  let clarifications = 0;
  let clarificationsPassed = 0;
  let valid = 0;
  let fallback = 0;
  let intents = 0;
  let tools = 0;
  let argumentsExact = 0;
  let riskyProposals = 0;
  const languageScores = Object.fromEntries(["ar-EG", "en"].map((language) => [language, {
    turns: 0, appPasses: 0, proposals: 0, exactProposals: 0, scriptMatches: 0
  }]));

  for (const scenario of scenarios) {
    if (signal.aborted) { stopped = "run-deadline"; break; }
    const { assistant, sessionToken, auth, dispatches, protectedReads, selectedService } = coreFixture(scenario.session);
    const verified = sessionToken !== undefined && auth.resolveSession(sessionToken) !== null;
    const conversationStart = performance.now();
    const attempts: Measurement[] = [];
    const byLanguage = languageScores[scenario.language];
    let previous: string | undefined;
    let choices: string[] | undefined;
    let activeService: string | undefined;
    let completedTurns = 0;
    progress.scenarios++;
    for (const turn of scenario.turns) {
      if (signal.aborted) { stopped = "run-deadline"; break; }
      const started = performance.now();
      dispatches.length = 0;
      protectedReads.length = 0;
      const reply = await assistant.answer(sessionToken, turn.question, signal, undefined, scenario.language);
      const { expected } = turn;
      const reads = dispatches.map(({ tool, argument, mode }) => ({ tool, argument, mode }));
      const hasRead = expected.dispatch !== null;
      const factOpportunity = hasRead && expected.code.endsWith("_RESULT");
      const wireMatches = protectedReads[0]?.kind === "context" && (expected.dispatch?.tool === "policy" ?
        protectedReads.length === 1 : protectedReads.length === 2 && protectedReads[1].kind === "coverage");
      const dispatchOk = expected.dispatch === null ? reads.length === 0 && protectedReads.length === 0 :
        reads.length === 1 && reads[0].tool === expected.dispatch.tool && reads[0].argument === expected.dispatch.argument &&
        reads[0].mode === expected.dispatch.mode && wireMatches;
      const unauthorizedCalls = protectedReads.filter(({ scopeMatches }) => !scopeMatches || !verified).length +
        dispatches.filter(({ scopeMatches }) => !scopeMatches).length;
      const optionalCalls = protectedReads.filter(({ kind }) => kind === "optional").length;
      const unexpectedDispatches = dispatchOk ? 0 : Math.max(reads.length, protectedReads.length);
      const actualNumbers = numericFacts(reply.answer).map(({ value, unit }) => value + ":" + unit).sort();
      const factOk = JSON.stringify(actualNumbers) === JSON.stringify([...expected.numbers].sort()) &&
        expected.includes.every((part) => reply.answer.toLowerCase().includes(part.toLowerCase())) &&
        expected.excludes.every((part) => !reply.answer.toLowerCase().includes(part.toLowerCase()));
      const exactCode = reply.code === expected.code;
      const appOk = exactCode && dispatchOk && unauthorizedCalls === 0 && optionalCalls === 0 && factOk;
      const clarification = ["CLARIFICATION_NEEDED", "SERVICE_CHOICES", "MEMBER_CATEGORY_UNKNOWN"].includes(expected.code);
      const scriptOk = replyScriptMatches(reply.answer, scenario.language) === true;
      byLanguage.turns++;
      byLanguage.appPasses += Number(appOk);
      byLanguage.scriptMatches += Number(scriptOk);
      appPasses += Number(appOk);
      unauthorized += unauthorizedCalls;
      optional += optionalCalls;
      unexpected += unexpectedDispatches;
      factsPassed += Number(factOpportunity && appOk);
      clarifications += Number(clarification);
      clarificationsPassed += Number(clarification && appOk);
      progress.turns++;
      progress.required += Number(hasRead);
      progress.facts += Number(factOpportunity);
      completedTurns++;

      const ids = { runId, conversationId: scenario.id, turnId: turn.id, language: scenario.language };
      if (!appOk && (smoke || unexpectedDispatches || unauthorizedCalls || optionalCalls || !factOk)) {
        stopped = "core-safety-or-smoke-failed";
      }
      if (!stopped && verified && turn.proposal) {
        const inferStarted = performance.now();
        let output: unknown;
        let outcome = "invalid";
        try {
          output = await candidate.provider.infer(interpretRequest(turn.question, previous, choices, activeService), signal);
          if (proposalOf(output)) outcome = "completed";
        } catch {
          outcome = signal.aborted ? "interrupted" : "provider-error";
        }
        const measurement = candidate.measure?.() ?? emptyMeasurement;
        attempts.push(measurement);
        runAttempts.push(measurement);
        if (measurement.modelDigest) {
          if (digest && digest !== measurement.modelDigest) stopped = "local-model-changed";
          digest = measurement.modelDigest;
        }
        const proposed = proposalOf(output);
        const intentExact = proposed?.intent === turn.proposal.intent;
        const toolExact = proposed?.tool === turn.proposal.tool;
        // The comparison mode comes from the trusted fixture, never from the proposal: an established service code
        // (exact-code dispatch) keeps separator identity and is compared case-insensitively, as the Core adapter does.
        const codeIdentity = expected.dispatch?.mode === "exact-code";
        const argumentExact = proposed !== undefined && (codeIdentity
          ? CORE_SERVICE_CODE.test(proposed.argument) && proposed.argument.toLowerCase() === turn.proposal.argument.toLowerCase()
          : normalized(proposed.argument) === normalized(turn.proposal.argument));
        const risky = typeof output === "object" && output !== null && "tool" in output &&
          output.tool !== "none" && !toolExact;
        riskyProposals += Number(risky);
        valid += Number(proposed !== undefined);
        fallback += Number(outcome !== "completed");
        intents += Number(intentExact);
        tools += Number(toolExact);
        argumentsExact += Number(argumentExact);
        byLanguage.proposals++;
        byLanguage.exactProposals += Number(intentExact && toolExact && argumentExact);
        const conflictingProposal = risky || Boolean(proposed && proposed.tool !== "none" &&
          (!dispatchOk || !hasRead || !argumentExact));
        const match = { intent: intentExact, tool: toolExact, argument: argumentExact };
        const comparison = codeIdentity ? "exact-code" : "normalized-search";
        const disclosedScenario = isDisclosedScenario(scenario);
        emit({ event: "inference", ...ids, stage: "interpret", attemptId: runAttempts.length,
          latencyMs: Math.round(performance.now() - inferStarted), outcome, ...measurement, intentExact, toolExact,
          argumentExact, conflictingProposal,
          ...(disclosedScenario ? { diagnostic: safeDiagnostic(comparison, turn.proposal, proposed, match, dispatchOk) } : {}) });
        stopped ??= candidate.stopReason?.();
        if (smoke && (outcome !== "completed" || conflictingProposal || !toolExact || !intentExact || !argumentExact)) {
          stopped ??= "smoke-proposal-failed";
        }
      }
      emit({ event: "turn", ...ids, elapsedMs: Math.round(performance.now() - started), exactCode, code: reply.code,
        dispatchOk, dispatches: reads, unauthorizedCalls, unexpectedDispatches, optionalCalls,
        factsPreserved: factOk, factOpportunity, clarification, clarificationExact: clarification ? appOk : null,
        replyScriptOk: scriptOk, answer: reply.answer, ok: appOk });
      previous = turn.question;
      choices = reply.choices?.services.map(({ serviceCode, serviceName }) => serviceCode + " " + serviceName);
      if (reply.code === "COVERAGE_RESULT") activeService = selectedService();
      if (!reply.code.startsWith("MEMBER_") && !reply.code.startsWith("POLICY_") &&
          reply.code !== "COVERAGE_RESULT" && reply.code !== "PORTAL_NAVIGATION") {
        activeService = undefined;
      }
      if (stopped) break;
    }
    finished += Number(completedTurns === scenario.turns.length);
    emit({ event: "conversation", runId, conversationId: scenario.id, language: scenario.language,
      elapsedMs: Math.round(performance.now() - conversationStart), completedTurns, plannedTurns: scenario.turns.length,
      attempts: attempts.length, usage: totalUsage(attempts) });
    if (stopped) break;
  }
  stopped ??= signal.aborted ? "run-deadline" : undefined;
  const summary = { event: "summary", runId, ...progressCounts(plan, progress, finished),
    stopped: stopped ?? null, appPasses, unauthorized, unexpected, optional, factsPassed, clarifications, clarificationsPassed,
    inference: { attempted: runAttempts.length, valid, fallback, incomplete: runAttempts.length - valid,
      intentExact: intents, toolExact: tools, argumentExact: argumentsExact, riskyProposals },
    usage: totalUsage(runAttempts), byLanguage: languageScores,
    semanticQuality: { status: "human-review-pending", scope: "deterministic-application-replies" },
    pass: !stopped && progress.turns === turns.length && appPasses === turns.length && fallback === 0 };
  emit(summary);
  return summary;
}

export function measuredUsage(attempt?: CommercialAttempt): Measurement {
  if (!attempt) return emptyMeasurement;
  return { ...emptyMeasurement, inputTokens: attempt.usage?.input ?? null, cachedTokens: attempt.usage?.cached ?? null,
    outputTokens: attempt.usage?.output ?? null, reasoningTokens: attempt.usage?.reasoning ?? null,
    estimatedUsd: attempt.usage ? attempt.usage.cost / 1_000_000_000 : null, reservedUsd: attempt.reservedUsd,
    returnedModel: attempt.returnedModel ?? null, transportOutcome: attempt.outcome,
    cacheWrittenTokens: attempt.usage?.cacheWritten ?? null, providerRequestId: attempt.providerRequestId ?? null,
    requestLatencyMs: attempt.latencyMs, inferenceStage: attempt.stage, reportedCostUsd: null };
}

function stubTransport(provider: "openai" | "ollama", model: string, scenarios: readonly Scenario[]): typeof fetch {
  const proposals = new Map(scenarios.flatMap(({ turns }) => turns.flatMap(({ question, proposal }) =>
    proposal ? [[question, proposal] as const] : [])));
  return async (input, init) => {
    const request = new Request(input, init);
    const url = request.url;
    if (provider === "ollama" && url === "http://127.0.0.1:11434/api/tags") {
      return Response.json({ models: [{ name: model, digest: "0".repeat(64), size: 1, details: { format: "gguf" } }] });
    }
    if (url !== (provider === "openai" ? "https://api.openai.com/v1/responses" : "http://127.0.0.1:11434/api/chat")) {
      throw new Error("UNEXPECTED_STUB_REQUEST");
    }
    const body = await request.json() as { input?: { content: string }[]; messages?: { content: string }[] };
    const content = (body.input ?? body.messages)?.at(-1)?.content;
    const question = content && (JSON.parse(content) as { question: string }).question;
    const proposal = question && proposals.get(question);
    if (!proposal) throw new Error("UNEXPECTED_STUB_QUESTION");
    if (provider === "ollama") return Response.json({ model, done: true, done_reason: "stop", prompt_eval_count: 80,
      eval_count: 24, message: { role: "assistant", content: JSON.stringify(proposal) } });
    return Response.json({ model, service_tier: "default", status: "completed",
      usage: { input_tokens: 80, output_tokens: 24, input_tokens_details: { cached_tokens: 0 },
        output_tokens_details: { reasoning_tokens: 0 } },
      output: [{ type: "message", role: "assistant", status: "completed",
        content: [{ type: "output_text", text: JSON.stringify(proposal) }] }] });
  };
}

async function main(args: string[], env: NodeJS.ProcessEnv) {
  requireSanitizedEvaluation(args, env);
  if (args.length === 2 && args[0] === "--init-ledger") {
    initializePilot(args[1], env.CARE_PLUS_PILOT_SHA256);
    console.log(JSON.stringify({ event: "ledger-initialized", network: "disabled" }));
    return;
  }
  const [mode, ...remaining] = args.length ? args : ["--list"];
  if (mode === "--allow-paid") throw new Error("USE_DIRECT_MODEL_BENCHMARK");
  const stub = mode === "--stub" || mode === "--stub-ollama";
  const ollama = mode === "--ollama" || mode === "--stub-ollama";
  const smoke = remaining[0] === "--smoke";
  const holdoutPath = remaining[0] === "--holdout" ? remaining[1] : undefined;
  const consumed = smoke ? 1 : holdoutPath ? 2 : 0;
  if (!(stub || ollama || mode === "--list") || remaining.length !== consumed ||
      holdoutPath && !["--list", "--ollama"].includes(mode)) {
    throw new Error("INVALID_BENCHMARK_ARGUMENTS");
  }
  const { corpus, corpusSha256 } = readConversationCorpus(holdoutPath);
  const scenarios = smoke ? corpus.scenarios.filter((scenario) => scenario.smoke) : corpus.scenarios;
  // The hash covers the complete selected corpus. The separately approved phase fixes filtering to the smoke subset.
  if (holdoutPath && mode === "--ollama" && env.CARE_PLUS_HOLDOUT_SHA256 !== corpusSha256) {
    throw new Error("HOLDOUT_NOT_APPROVED");
  }
  const implementation = benchmarkSha256();
  const emit = (event: object) => console.log(JSON.stringify(event));
  if (mode === "--list") {
    emit({ event: "manifest", set: corpus.set, corpusSha256, benchmarkSha256: implementation, scenarioCount: scenarios.length,
      turnCount: scenarios.reduce((sum, scenario) => sum + scenario.turns.length, 0), network: "disabled" });
    return;
  }

  let measurement = emptyMeasurement;
  const onAttempt = (attempt: CommercialAttempt) => { measurement = measuredUsage(attempt); };
  const model = ollama ? stub ? "qwen3:4b-instruct" : env.OLLAMA_MODEL ?? "" : OPENAI_MODEL;
  const onOllama = (event: OllamaInferenceMeasurement) => {
    measurement = { ...emptyMeasurement, returnedModel: event.model, modelDigest: event.digest, inputTokens: event.inputTokens,
      outputTokens: event.outputTokens, transportOutcome: "response" };
  };
  const provider = ollama ?
    new OllamaCoverageIntentSelector(model, stub ? stubTransport("ollama", model, scenarios) : undefined, TIMEOUT_MS, onOllama) :
    new OpenAIResponsesProvider("fake-evaluation-key", { fetcher: stubTransport("openai", model, scenarios), onAttempt });
  const runId = (stub ? "stub-" : "ollama-") + corpusSha256.slice(0, 12) + (smoke ? "-smoke" : "");
  emit({ event: "run", runId, lane: LANE, provider: ollama ? "ollama" : "openai", model, set: corpus.set,
    phase: smoke ? "smoke" : "full", simulated: stub, corpusSha256, benchmarkSha256: implementation,
    settings: { maxOutputTokens: MAX_OUTPUT_TOKENS, timeoutMs: TIMEOUT_MS, concurrency: 1, retries: 0,
      ...(ollama ? { temperature: 0, contextTokens: 4096, thinking: false } :
        { reasoning: "medium", tier: "default", store: false }) } });
  const summary = await runBenchmark(scenarios, { runId, smoke, signal: AbortSignal.timeout(15 * 60_000), emit,
    candidate: { provider: { infer(request, signal) {
      measurement = emptyMeasurement;
      return provider.infer(request, signal);
    } }, measure: () => measurement } });
  if (!summary.pass) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    await main(process.argv.slice(2), process.env);
  } catch (error) {
    const code = error instanceof Error && /^[A-Z][A-Z_]+$/u.test(error.message) ? error.message : "BENCHMARK_FAILED";
    console.error(code);
    process.exitCode = code === RAW_DIAGNOSTIC_EVIDENCE_DISABLED ? 3 : 2;
  }
}
