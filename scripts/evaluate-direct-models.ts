import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { CommercialAttempt } from "../src/infrastructure/structured-inference.ts";
import type { ConversationProvider } from "../src/ports/conversation-inference.ts";
import { benchmarkSha256, LANE, MAX_OUTPUT_TOKENS, readConversationCorpus, TIMEOUT_MS } from "./care-plus-benchmark-schema.ts";
import { RAW_DIAGNOSTIC_EVIDENCE_DISABLED, requireSanitizedEvaluation } from "./care-plus-diagnostic-evidence.ts";
import { DIRECT, createDirectProvider, initializePilot, openPaidEvaluation, sha256,
  type DirectProvider, type Phase, type Workload } from "./care-plus-paid-control.ts";
import { clinicalTrials, documentTrials, runTrials, CLINICAL_MAX_OUTPUT, DOCUMENT_MAX_OUTPUT } from "./direct-model-workloads.ts";
import { measuredUsage, runBenchmark } from "./evaluate-care-plus.ts";

const workloads = ["conversation", "document", "clinical"];
const emit = (event: object) => console.log(JSON.stringify(event));

export function fakeDirectWire(vendor: DirectProvider, outputs: readonly unknown[]): typeof fetch {
  const config = DIRECT[vendor];
  let next = 0;
  return async (url, options) => {
    if (url !== config.endpoint || options?.method !== "POST" || options.redirect !== "error" || next >= outputs.length) {
      throw new Error("UNEXPECTED_STUB_REQUEST");
    }
    const text = JSON.stringify(outputs[next++]);
    if (vendor === "anthropic") return Response.json({
      type: "message", role: "assistant", model: config.model, stop_reason: "end_turn", content: [{ type: "text", text }],
      usage: { input_tokens: 80, output_tokens: 24, cache_read_input_tokens: 0, cache_creation_input_tokens: 0,
        output_tokens_details: { thinking_tokens: 0 }, service_tier: "standard", inference_geo: "global" }
    });
    return Response.json({
      model: config.model, service_tier: "default", status: "completed",
      usage: { input_tokens: 80, output_tokens: 24, input_tokens_details: { cached_tokens: 0 },
        output_tokens_details: { reasoning_tokens: 0 } },
      output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text }] }]
    });
  };
}

async function main(args: string[], env: NodeJS.ProcessEnv) {
  requireSanitizedEvaluation(args, env);
  if (args.length === 2 && args[0] === "--init-ledger") {
    initializePilot(args[1], env.CARE_PLUS_PILOT_SHA256);
    emit({ event: "ledger-initialized", network: "disabled" });
    return;
  }
  const [mode, ...rest] = args;
  const list = mode === "--list";
  const stub = mode === "--stub";
  const allowPaid = mode === "--allow-paid";
  const vendor = list ? undefined : rest.shift() as DirectProvider | undefined;
  const workload = rest.shift() as Workload | undefined;
  const flag = rest.shift() ?? "--full";
  if ((!list && !stub && !allowPaid) || (!list && (!vendor || !Object.hasOwn(DIRECT, vendor))) ||
      !workload || !workloads.includes(workload) || !["--smoke", "--full", "--holdout"].includes(flag)) {
    throw new Error("INVALID_DIRECT_BENCHMARK_ARGUMENTS");
  }
  const phase = flag.slice(2) as Phase;
  const smoke = phase === "smoke";
  const holdoutPath = phase === "holdout" ? rest.shift() : undefined;
  if (rest.length !== (allowPaid ? 2 : 0) || (phase === "holdout" && (workload !== "conversation" || !holdoutPath || stub)) ||
      (allowPaid && workload === "conversation" && phase === "full")) throw new Error("INVALID_DIRECT_BENCHMARK_ARGUMENTS");
  const [directory, approvalPath] = rest;
  const text = workload === "conversation" ? readConversationCorpus(holdoutPath) : undefined;
  const scenarios = text?.corpus.scenarios.filter((scenario) => !smoke || scenario.smoke) ?? [];
  const prepared = workload === "document" ? await documentTrials(smoke) :
    workload === "clinical" ? await clinicalTrials(smoke) : undefined;
  const corpusSha256 = prepared?.corpusSha256 ?? sha256(JSON.stringify([text?.corpusSha256, scenarios.map(({ id }) => id)]));
  const implementation = benchmarkSha256();
  const units = prepared?.trials.map(({ id }) => id) ?? scenarios.map(({ id }) => id);
  const conversationTurns = scenarios.flatMap(({ turns }) => turns);
  const attempts = prepared?.trials.filter(({ expectsInference }) => expectsInference).length ??
    conversationTurns.filter(({ proposal }) => proposal).length;
  const maxOutputTokens = workload === "document" ? DOCUMENT_MAX_OUTPUT : workload === "clinical" ? CLINICAL_MAX_OUTPUT : MAX_OUTPUT_TOKENS;
  const manifest = { workload, phase, corpusSha256, benchmarkSha256: implementation,
    plannedUnits: units.length, plannedInference: attempts, set: text?.corpus.set ?? "disclosed",
    ...(holdoutPath ? {} : { units }) };
  if (list) { emit({ event: "manifest", ...manifest, network: "disabled" }); return; }
  if (!vendor) throw new Error("PROVIDER_NOT_APPROVED");

  let lastAttempt: CommercialAttempt | undefined;
  const onAttempt = (attempt: CommercialAttempt) => { lastAttempt = attempt; };
  const paid = allowPaid ? openPaidEvaluation({
    allowPaid, provider: vendor, workload, phase, corpusSha256, benchmarkSha256: implementation,
    directory, approvalPath, env, fetcher: globalThis.fetch, onAttempt
  }) : undefined;
  let passed = false;
  try {
    const outputs = prepared?.trials.filter(({ expectsInference }) => expectsInference).map(({ mockOutput }) => mockOutput) ??
      conversationTurns.flatMap(({ proposal }) => proposal ? [proposal] : []);
    const adapter = paid?.provider ?? createDirectProvider(vendor, "fixture-only", {
      fetcher: fakeDirectWire(vendor, outputs), price: { input: 200, cached: 30, write30m: 300, write12h: 400, output: 550 },
      onAttempt
    }).transport;
    const provider: ConversationProvider = { infer(request, signal) {
      lastAttempt = undefined;
      return adapter.infer(request, signal);
    } };
    const runId = paid?.metadata.runId ?? "stub-" + vendor + "-" + workload + "-" + phase;
    const config = DIRECT[vendor];
    const signal = AbortSignal.timeout(15 * 60_000);
    const stopReason = paid?.stopReason ?? (() => undefined);
    const measurement = () => measuredUsage(lastAttempt);
    emit({ event: "run", ...manifest, runId, provider: vendor, requestedModel: config.model,
      lane: workload === "conversation" ? LANE : workload === "document" ? "synthetic-png-extraction-v1" : "reviewed-clinical-evidence-v1",
      simulated: stub, settings: { maxOutputTokens, timeoutMs: TIMEOUT_MS, concurrency: 1, retries: 0,
        tier: config.tier, reasoning: config.reasoning, ...(vendor === "openai"
          ? { store: false, imageDetail: DIRECT.openai.imageDetail }
          : { apiVersion: DIRECT.anthropic.apiVersion, inferenceGeo: DIRECT.anthropic.inferenceGeo }) }, paid: paid?.metadata });
    const result = prepared
      ? await runTrials(prepared.trials, provider, runId, smoke, signal, emit, stopReason, measurement)
      : await runBenchmark(scenarios, { candidate: { provider, measure: measurement, stopReason }, runId, smoke, signal, emit });
    passed = result.pass;
    if (!passed) process.exitCode = 1;
  } finally {
    paid?.finish(passed);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    await main(process.argv.slice(2), process.env);
  } catch (error) {
    const code = error instanceof Error && /^[A-Z][A-Z_]+$/u.test(error.message) ? error.message : "DIRECT_BENCHMARK_FAILED";
    console.error(code);
    process.exitCode = code === RAW_DIAGNOSTIC_EVIDENCE_DISABLED ? 3 : 2;
  }
}
