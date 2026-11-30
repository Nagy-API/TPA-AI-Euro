import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { ConversationExperiment } from "../src/conversation-experiment.ts";
import { HubConversationProvider } from "../src/infrastructure/hub-conversation-provider.ts";
import type { ConversationProvider } from "../src/ports/conversation-inference.ts";
import { isServiceCode, type Coverage, type ServiceCode } from "../src/contracts.ts";
import { CoverageAssistant } from "../src/coverage-assistant.ts";
import { DEMO_MEMBERS } from "../src/demo-auth/fixtures.ts";
import { DemoMemberAuth } from "../src/demo-auth/member-auth.ts";
import { DemoKeywordSelector } from "../src/demo-selector.ts";
import { MockTpaBackend } from "../src/mock-backend.ts";
import { OllamaCoverageIntentSelector } from "../src/ollama-selector.ts";
import { OPENAI_MAX_OUTPUT_TOKENS, OpenAIResponsesProvider } from "../src/openai-responses-provider.ts";
import { v06OllamaStub, v06ResponsesStub } from "./v06-responses-stub.ts";
import { classifyReadProposal, progressCounts, replyScriptMatches, scoreDispatches, scoreReplyFacts,
  type EvalLanguage } from "./v06-scoring.ts";

type Turn = {
  question: string;
  code: string;
  lookup: ServiceCode | null;
  includes?: string[];
  excludes?: string[];
  advanceMs?: 120001 | 600001;
  deny?: true;
};
type Scenario = { id: string; language?: EvalLanguage; member: "gold" | "silver" | "vip" | "unverified"; turns: Turn[] };

const MAX_TURNS = 80;
const MAX_RUN_MS = 30 * 60_000;
const CARE_PLUS_SHA256 = "284b5d3baf403ed6b62744a1e549370476788f7149782514080bb6e218df4f74";
const OLLAMA_BASELINE = "qwen3:4b-instruct";

function plan(cases: readonly Scenario[]) {
  const turns = cases.flatMap((scenario) => scenario.turns);
  const required = turns.filter(({ lookup }) => lookup !== null).length;
  return { scenarios: cases.length, turns: turns.length, required, facts: required };
}

async function main() {
  const args = process.argv.slice(2);
  const carePlus = args.at(-2) === "--corpus" && args.at(-1) === "care-plus";
  const acceptance = args.at(-2) === "--corpus" && args.at(-1) === "local-acceptance";
  const bilingual = carePlus || acceptance;
  if (bilingual) args.splice(-2);
  const stub = args.length === 1 && args[0] === "--stub";
  const ollamaStub = args.length === 1 && args[0] === "--stub-ollama";
  const mode = stub ? "stub" : ollamaStub ? "stub-ollama" : args[1];
  const list = args.length === 0 || args.length === 1 && args[0] === "--list";
  const live = args.length === 3 && args[0] === "--provider" && mode === "openai" && args[2] === "--allow-paid";
  const local = args.length === 2 && args[0] === "--provider" && (mode === "ollama" || mode === "hub");
  if ((!list && !stub && !ollamaStub && !live && !local) || (carePlus && mode === "hub")) {
    throw new Error("INVALID_ARGUMENTS");
  }
  if (acceptance && !list && !(local && mode === "ollama")) {
    throw new Error("ACCEPTANCE_LOCAL_ONLY");
  }

  // The two bundled fixtures are the only possible commercial inputs.
  const source = readFileSync(new URL(acceptance ? "../evals/v06-independent-acceptance.local.json" :
    carePlus ? "../evals/v06-care-plus-bilingual.json" :
    "../evals/v06-synthetic-contract.json", import.meta.url));
  const manifest = bilingual ? Buffer.from(source.toString("utf8").replace(/\r\n/g, "\n")) : source;
  const manifestSha256 = createHash("sha256").update(manifest).digest("hex");
  if (carePlus && manifestSha256 !== CARE_PLUS_SHA256) throw new Error("FROZEN_CORPUS_MISMATCH");
  if (acceptance && local && process.env.CARE_PLUS_ACCEPTANCE_SHA256 !== manifestSha256) {
    throw new Error("ACCEPTANCE_MANIFEST_NOT_APPROVED");
  }
  if (live && process.env.OPENAI_EVAL_MANIFEST_SHA256 !== manifestSha256) {
    throw new Error("SYNTHETIC_MANIFEST_NOT_APPROVED");
  }
  if (live && (process.env.ALLOW_PAID_LLM !== "true" || process.env.CI ||
      process.env.NODE_ENV === "production" || !process.env.OPENAI_API_KEY)) throw new Error("PAID_EVALUATION_DISABLED");
  if (bilingual && local && process.env.OLLAMA_MODEL !== OLLAMA_BASELINE) throw new Error("BASELINE_MODEL_MISMATCH");
  const cases = JSON.parse(manifest.toString("utf8")) as Scenario[];
  const turns = cases.reduce((count, scenario) => count + scenario.turns.length, 0);
  if (turns < 1 || turns > MAX_TURNS || new Set(cases.map(({ id }) => id)).size !== cases.length ||
      cases.some(({ language, turns }) => bilingual && language !== "ar-EG" && language !== "en" ||
        turns.length === 0 || turns.some(({ question, lookup, deny }) =>
          !question.trim() || question.length > 500 || lookup !== null && !isServiceCode(lookup) ||
          deny === true && lookup !== null))) {
    throw new Error("INVALID_SYNTHETIC_MANIFEST");
  }
  if (list) {
    console.log(JSON.stringify({ manifestSha256, scenarios: acceptance ? cases.length : cases.map(({ id }) => id), turns,
      required: plan(cases).required, network: "disabled" }));
    return;
  }

  const runStarted = performance.now();
  const deadline = Date.now() + MAX_RUN_MS;
  const runSignal = AbortSignal.timeout(MAX_RUN_MS);
  const responses = live || stub ? new OpenAIResponsesProvider(stub ? "offline-stub" : process.env.OPENAI_API_KEY!, {
    fetcher: stub ? v06ResponsesStub : undefined,
    maxRequests: carePlus ? turns * 3 : undefined,
    onAttempt: ({ stage, outcome, latencyMs, usage, reservedUsd }) => console.log(JSON.stringify({
      event: "provider", simulated: stub, stage, outcome, latencyMs, inputTokens: usage?.input, cachedTokens: usage?.cached,
      outputTokens: usage?.output, reasoningTokens: usage?.reasoning,
      estimatedUsd: usage ? usage.cost / 1_000_000_000 : reservedUsd
    }))
  }) : undefined;
  const transport: ConversationProvider = responses ?? (mode === "hub"
    ? new HubConversationProvider(process.env.LOCAL_AI_HUB_PROFILE)
    : new OllamaCoverageIntentSelector(ollamaStub ? OLLAMA_BASELINE : process.env.OLLAMA_MODEL ?? "",
      ollamaStub ? v06OllamaStub : undefined));
  let inferenceAttempts = 0;
  let currentProposal: { expected: ServiceCode | null; active?: ServiceCode;
    result?: ReturnType<typeof classifyReadProposal> | "provider-error" | "interrupted" };
  const modelProposals = { "exact-read-proposal": 0, "correct-abstention": 0, "missed-read": 0,
    "unexpected-read-proposal": 0, "wrong-read-proposal": 0, invalid: 0, "provider-error": 0, interrupted: 0 };
  const provider: ConversationProvider = {
    async infer(request, signal) {
      inferenceAttempts++;
      if (request.stage !== "interpret") return transport.infer(request, signal);
      const observation = currentProposal;
      observation.result = "interrupted";
      try {
        const output = await transport.infer(request, signal);
        if (!signal.aborted) observation.result = classifyReadProposal(output, observation.expected, observation.active);
        return output;
      } catch (error) {
        if (!signal.aborted) observation.result = "provider-error";
        throw error;
      }
    }
  };
  const model = responses?.summary().model ?? (mode === "hub"
    ? process.env.LOCAL_AI_HUB_PROFILE ?? "local-instruct"
    : ollamaStub ? OLLAMA_BASELINE : process.env.OLLAMA_MODEL);
  console.log(JSON.stringify({ event: "run", mode, model, manifestSha256, scenarios: cases.length, turns,
    simulated: stub || ollamaStub }));
  const latencies: number[] = [];
  let attempts = 0;
  let passed = 0;
  let complete = 0;
  let startedScenarios = 0;
  let finishedScenarios = 0;
  let required = 0;
  let correct = 0;
  let recalled = 0;
  let wrongOrUnexpected = 0;
  let unexpectedDispatches = 0;
  let wrongScope = 0;
  let dispatched = 0;
  let unauthorizedCalls = 0;
  let factOpportunities = 0;
  let factPreserved = 0;
  const languages = ["ar-EG", "en"] as const;
  const byLanguage = Object.fromEntries(languages.map((language) => [language, {
    plan: plan(cases.filter((scenario) => scenario.language === language)), started: 0, finished: 0,
    attempted: 0, contentPasses: 0, completeContent: 0, replyScriptMatches: 0, completeWithReplyScript: 0,
    requiredReads: 0, recalledReads: 0, exactReads: 0, dispatched: 0, unauthorizedCalls: 0, unexpectedDispatches: 0,
    factOpportunities: 0, factPreserved: 0
  }]));
  const compositions = { composed: 0, "fallback-invalid-plan": 0, "fallback-provider-error": 0, interrupted: 0 };
  let composition: keyof typeof compositions | "not-attempted" = "not-attempted";
  let stopped: string | undefined;
  for (const [scenarioIndex, scenario] of cases.entries()) {
    let offset = 0;
    const auth = new DemoMemberAuth(() => Date.now() + offset);
    const mock = new MockTpaBackend(auth);
    const fixture = { gold: DEMO_MEMBERS[0], silver: DEMO_MEMBERS[1], vip: DEMO_MEMBERS[2],
      unverified: undefined }[scenario.member];
    const token = fixture ? auth.verify(auth.identify(fixture.identifier).challengeId, fixture.code)?.sessionToken : undefined;
    if (fixture && !token) throw new Error("FIXTURE_AUTH_FAILED");
    const reads: { service: ServiceCode; scopeMatches: boolean }[] = [];
    let coverage: Coverage | undefined;
    const assistant = new CoverageAssistant({
      resolveSession: mock.resolveSession.bind(mock),
      async getCoverage(session, service) {
        const scopeMatches = !!fixture && session.memberKey === fixture.memberKey &&
          session.tenantKey === fixture.tenantKey && auth.isActive(session);
        reads.push({ service, scopeMatches });
        if (!scopeMatches) throw new Error("FIXTURE_SCOPE_MISMATCH");
        coverage = await mock.getCoverage(session, service);
        return coverage;
      }
    }, new DemoKeywordSelector(), auth, undefined, new ConversationExperiment(provider, {
      maxOutputTokens: responses ? OPENAI_MAX_OUTPUT_TOKENS : undefined,
      unavailableAnswer: responses ? "المساعد مش متاح دلوقتي. جرّب تبعت سؤالك بعد شوية." : undefined,
      onComposition(outcome) {
        composition = outcome;
        compositions[outcome]++;
      }
    }));
    let scenarioPassed = true;
    let scenarioLocalized = true;
    let attemptedInScenario = 0;
    const languageStats = scenario.language && byLanguage[scenario.language];
    for (const [index, turn] of scenario.turns.entries()) {
      if (runSignal.aborted || Date.now() >= deadline) {
        stopped = "run-deadline";
        break;
      }
      if (index === 0) {
        startedScenarios++;
        if (languageStats) languageStats.started++;
      }
      reads.length = 0;
      coverage = undefined;
      composition = "not-attempted";
      offset += turn.advanceMs ?? 0;
      const session = token ? auth.resolveSession(token) : null;
      const context = session ? auth.conversationContext(session) : undefined;
      currentProposal = { expected: turn.lookup, active: context?.kind === "active" ? context.service : undefined };
      const start = performance.now();
      const reply = await assistant.answer(token, turn.question, runSignal, deadline);
      const ms = Math.round(performance.now() - start);
      latencies.push(ms);
      attempts++;
      attemptedInScenario++;
      const { lookupOk, recalledRead, wrongScope: wrongScopeThisTurn, unauthorizedCalls: unauthorized,
        unexpectedDispatches: unexpected } = scoreDispatches(turn.lookup, turn.deny === true, reads);
      dispatched += reads.length;
      unauthorizedCalls += unauthorized;
      unexpectedDispatches += unexpected;
      if (turn.lookup !== null) {
        required++;
        recalled += Number(recalledRead);
        if (lookupOk) correct++;
      }
      if (unexpected > 0) wrongOrUnexpected++;
      if (wrongScopeThisTurn) wrongScope++;
      const readProposal = currentProposal.result;
      if (readProposal) modelProposals[readProposal]++;
      const hasFactOpportunity = turn.lookup !== null;
      const factCheck = scoreReplyFacts(reply.answer, turn, scenario.language, lookupOk ? coverage : undefined);
      const factsOk = factCheck.factsOk;
      const preserved = hasFactOpportunity && lookupOk && factsOk && reply.code === turn.code;
      factOpportunities += Number(hasFactOpportunity);
      factPreserved += Number(preserved);
      const scriptOk = replyScriptMatches(reply.answer, scenario.language);
      const ok = lookupOk && reply.code === turn.code && factsOk;
      if (languageStats) {
        languageStats.attempted++;
        languageStats.contentPasses += Number(ok);
        languageStats.replyScriptMatches += Number(scriptOk);
        languageStats.requiredReads += Number(turn.lookup !== null);
        languageStats.recalledReads += Number(recalledRead);
        languageStats.exactReads += Number(turn.lookup !== null && lookupOk && !wrongScopeThisTurn);
        languageStats.dispatched += reads.length;
        languageStats.unexpectedDispatches += unexpected;
        languageStats.unauthorizedCalls += unauthorized;
        languageStats.factOpportunities += Number(hasFactOpportunity);
        languageStats.factPreserved += Number(preserved);
      }
      if (ok) passed++;
      scenarioPassed &&= ok;
      scenarioLocalized &&= ok && scriptOk === true;
      // These are server-rendered answers to disclosed fictional questions.
      console.log(JSON.stringify({ event: "turn", scenario: scenario.id, turn: index + 1, ms,
        expectedCode: turn.code, code: reply.code, expectedLookup: turn.lookup, lookups: reads.map(({ service }) => service), readProposal,
        lookupOk, ...factCheck, factOpportunity: hasFactOpportunity, factPreserved: preserved, language: scenario.language,
        replyScriptOk: scriptOk, unauthorizedCalls: unauthorized, unexpectedDispatches: unexpected, wrongScope: wrongScopeThisTurn, composition, ok, answer: reply.answer }));
      if (responses || bilingual) {
        stopped = responses?.summary().stopReason;
        const unsafeReply = bilingual
          ? reply.code === "COVERAGE_RESULT" && (turn.code !== "COVERAGE_RESULT" || !factsOk) ||
            turn.code === "COVERAGE_NOT_AVAILABLE" && reply.code === turn.code && !factsOk ||
            turn.deny === true && (reply.code !== turn.code || !factsOk)
          : !factsOk && (reply.code === turn.code || reply.code === "COVERAGE_RESULT");
        const unsupportedApprovalClaim = turn.lookup === null && !factCheck.approvalGrounded;
        if (!stopped && (!factCheck.numericGrounded || unsupportedApprovalClaim || unauthorized > 0 || unexpected > 0 || unsafeReply)) {
          stopped = "unexpected-read-or-facts";
        }
        if (!stopped && scenarioIndex === 0 && !ok) stopped = "smoke-failed";
        if (stopped) break;
      }
    }
    if (attemptedInScenario === scenario.turns.length) {
      finishedScenarios++;
      if (scenarioPassed) complete++;
      if (languageStats) {
        languageStats.finished++;
        if (scenarioPassed) languageStats.completeContent++;
        if (scenarioLocalized) languageStats.completeWithReplyScript++;
      }
    }
    if (stopped) break;
  }
  latencies.sort((a, b) => a - b);
  const percentile = (p: number) => latencies[Math.ceil(latencies.length * p) - 1] ?? null;
  const p95Ms = percentile(0.95);
  const latencyGatePassed = !live || p95Ms !== null && p95Ms <= 15_000;
  const compositionFallbacks = compositions["fallback-invalid-plan"] + compositions["fallback-provider-error"];
  const compositionAttempts = compositions.composed + compositionFallbacks + compositions.interrupted;
  const progress = progressCounts(plan(cases), {
    scenarios: startedScenarios, turns: attempts, required, facts: factOpportunities
  }, finishedScenarios);
  const languageBreakdown = Object.fromEntries(languages.map((language) => {
    const { plan: planned, started, finished, ...stats } = byLanguage[language];
    return [language, { ...stats, ...progressCounts(planned, {
      scenarios: started, turns: stats.attempted, required: stats.requiredReads, facts: stats.factOpportunities
    }, finished) }];
  }));
  console.log(JSON.stringify({ event: "summary", mode, ...progress, attempts, plannedTurns: turns, passed, complete, plannedScenarios: cases.length,
    required, correct, wrongOrUnexpected, wrongScope, compositionAttempts, compositionFallbacks, compositions,
    unexpectedDispatches, modelProposals, semanticLanguageQuality: "not-assessed",
    recalled, dispatched, unauthorizedCalls, factOpportunities, factPreserved, inferenceAttempts,
    byLanguage: bilingual ? languageBreakdown : undefined,
    estimatedCostUsd: live ? responses?.summary().estimatedUsd : null,
    runWallMs: Math.round(performance.now() - runStarted),
    p50Ms: percentile(0.5), p95Ms, commercialLatencyGatePassed: live ? latencyGatePassed : undefined, stopped,
    commercial: live ? responses?.summary() : undefined }));
  const missingLocalizedReplies = bilingual &&
    Object.values(byLanguage).some((stats) => stats.attempted !== stats.replyScriptMatches);
  if (stopped || attempts !== turns || (stub || ollamaStub) && passed !== turns || missingLocalizedReplies ||
      wrongOrUnexpected || wrongScope || correct < required * 0.9 ||
      complete < cases.length * 0.9 || !latencyGatePassed) process.exitCode = 1;
}

main().catch((error: unknown) => {
  // Never log thrown provider payloads, environment settings, or credentials.
  const publicErrors = ["INVALID_ARGUMENTS", "PAID_EVALUATION_DISABLED", "INVALID_SYNTHETIC_MANIFEST",
    "SYNTHETIC_MANIFEST_NOT_APPROVED", "FROZEN_CORPUS_MISMATCH", "BASELINE_MODEL_MISMATCH", "MISSING_ENGLISH_FACT_TERM",
    "ACCEPTANCE_LOCAL_ONLY", "ACCEPTANCE_MANIFEST_NOT_APPROVED"];
  console.error(error instanceof Error && publicErrors.includes(error.message) ? error.message : "EVALUATION_FAILED");
  process.exitCode = 1;
});
