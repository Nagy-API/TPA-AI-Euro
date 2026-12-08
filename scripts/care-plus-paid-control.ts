import { createHash } from "node:crypto";
import { closeSync, constants, fsyncSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { AnthropicMessagesProvider, HAIKU_MODEL, MESSAGES_URL, MESSAGES_VERSION } from "../src/anthropic-messages-provider.ts";
import { LUNA_MODEL, OpenAIResponsesProvider, RESPONSES_URL } from "../src/openai-responses-provider.ts";
import type { CommercialAttempt, InferencePrice } from "../src/infrastructure/structured-inference.ts";
import type { ConversationProvider } from "../src/ports/conversation-inference.ts";
import { isRecord } from "../src/record-validation.ts";

const USD = 1_000_000_000;
const DAY = 86_400_000;
const ID = /^[a-z0-9][a-z0-9._-]{0,79}$/u;
const MODEL = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/u;
const HASH = /^[a-f0-9]{64}$/u;
const MAX = { totalUsd: 5, candidateUsd: 2, smokeUsd: 0.50, candidateAttempts: 60, smokeAttempts: 12 };
type Limits = typeof MAX;
export type Workload = "conversation" | "document" | "clinical";
export type Phase = "smoke" | "holdout" | "full";
export const DIRECT = {
  openai: { model: LUNA_MODEL, tier: "default", endpoint: RESPONSES_URL, key: "OPENAI_API_KEY", scope: "OPENAI_PROJECT_ID",
    reasoning: "low", imageDetail: "high" },
  anthropic: { model: HAIKU_MODEL, tier: "standard_only", endpoint: MESSAGES_URL, key: "ANTHROPIC_API_KEY",
    scope: "ANTHROPIC_WORKSPACE_ID", reasoning: "adaptive-low", apiVersion: MESSAGES_VERSION, inferenceGeo: "global" }
} as const;
export type DirectProvider = keyof typeof DIRECT;
type Price = { asOf: string; source: string; nanosPerToken: InferencePrice };
type Approval = {
  version: 1; pilotSha256: string; runId: string; approvedBy: string; environment: "development";
  provider: DirectProvider; model: string; tier: string; phase: Phase; workload: Workload; corpusSha256: string; benchmarkSha256: string;
  projectId: string; expiresAt: string; pricing: Price;
};
type Run = { event: "start"; runId: string; candidate: string; phase: Phase; approvalSha256: string; setupSha256: string };
type Reservation = { event: "reserve"; runId: string; nanos: number };
type Finish = { event: "finish"; runId: string; passed: boolean; usageUnavailable?: true };
type Entry = Run | Reservation | Finish;
type Environment = Readonly<Record<string, string | undefined>>;

export function sha256(bytes: string | Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function assert(condition: unknown, code: string): asserts condition {
  if (!condition) throw new Error(code);
}

function validDate(value: unknown, dayOnly: boolean): value is string {
  if (typeof value !== "string" ||
      !(dayOnly ? /^\d{4}-\d{2}-\d{2}$/u : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u).test(value)) return false;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return false;
  const iso = new Date(parsed).toISOString();
  return value === (dayOnly ? iso.slice(0, 10) : iso.replace(".000Z", "Z"));
}

function boundedInteger(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= max;
}

function textMatches(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

function readPilot(directory: string, sha: string | undefined) {
  assert(isAbsolute(directory), "PILOT_DIRECTORY_MUST_BE_ABSOLUTE");
  const root = realpathSync(directory);
  const bytes = readFileSync(join(root, "pilot.json"));
  assert(sha === sha256(bytes), "PILOT_NOT_APPROVED");
  const value: unknown = JSON.parse(bytes.toString("utf8"));
  assert(isRecord(value) && value.version === 1 && textMatches(value.pilotId, ID) &&
    value.ledgerDirectory === root && isRecord(value.limits), "INVALID_PILOT");
  const limits = value.limits;
  for (const key of Object.keys(MAX) as (keyof Limits)[]) {
    const scale = key.endsWith("Usd") ? USD : 1;
    assert(typeof limits[key] === "number" && boundedInteger(limits[key] * scale, MAX[key] * scale), "INVALID_PILOT_LIMITS");
  }
  const approved = limits as Limits;
  assert(approved.smokeUsd <= approved.candidateUsd && approved.candidateUsd <= approved.totalUsd &&
    approved.smokeAttempts <= approved.candidateAttempts, "INVALID_PILOT_LIMITS");
  return { root, sha, limits: approved, ledger: join(root, "ledger.ndjson"), lock: join(root, "ledger.lock") };
}

function readApproval(options: Parameters<typeof openPaidEvaluation>[0], pilotSha: string, now: number): Approval {
  const { approvalPath: path, provider, phase, workload, corpusSha256, benchmarkSha256, env } = options;
  const config = DIRECT[provider];
  const bytes = readFileSync(path);
  assert(env.CARE_PLUS_APPROVAL_SHA256 === sha256(bytes), "RUN_NOT_APPROVED");
  const value: unknown = JSON.parse(bytes.toString("utf8"));
  assert(isRecord(value) && value.version === 1 && value.pilotSha256 === pilotSha && textMatches(value.runId, ID) &&
    typeof value.approvedBy === "string" && value.approvedBy.trim() && value.environment === "development" &&
    value.provider === provider && value.tier === config.tier && value.model === config.model &&
    value.phase === phase && value.workload === workload &&
    textMatches(value.corpusSha256, HASH) && value.corpusSha256 === corpusSha256 &&
    textMatches(value.benchmarkSha256, HASH) && value.benchmarkSha256 === benchmarkSha256 &&
    textMatches(value.projectId, provider === "openai" ? /^proj_[a-zA-Z0-9_-]{4,120}$/u : /^wrkspc_[a-zA-Z0-9_-]{4,120}$/u) &&
    value.projectId === env[config.scope] &&
    validDate(value.expiresAt, false) && Date.parse(value.expiresAt) > now && Date.parse(value.expiresAt) <= now + 7 * DAY &&
    isRecord(value.pricing), "INVALID_RUN_APPROVAL");
  const { pricing } = value;
  assert(validDate(pricing.asOf, true) && Date.parse(pricing.asOf) <= now && Date.parse(pricing.asOf) >= now - 30 * DAY &&
    textMatches(pricing.source, provider === "openai"
      ? /^https:\/\/(?:openai\.com|developers\.openai\.com|platform\.openai\.com)\/\S+$/u
      : /^https:\/\/platform\.claude\.com\/\S+$/u) &&
    isRecord(pricing.nanosPerToken), "INVALID_PRICING");
  const rates = pricing.nanosPerToken;
  for (const key of ["input", "cached", "write30m", "write12h", "output"]) {
    assert(boundedInteger(rates[key], USD), "INVALID_PRICING");
  }
  assert((rates.write12h as number) >= Math.max(rates.input as number, rates.cached as number, rates.write30m as number),
    "INVALID_PRICING");
  return value as Approval;
}

function writeDurably(path: string, entry: unknown, flag: "a" | "wx"): void {
  const file = openSync(path, flag === "a" ? constants.O_WRONLY | constants.O_APPEND : flag, 0o600);
  try {
    writeFileSync(file, JSON.stringify(entry) + "\n");
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}

function readJournal(path: string, pilotSha256: string, limits: Limits): Entry[] {
  const contents = readFileSync(path, "utf8");
  assert(contents.endsWith("\n"), "INVALID_LEDGER");
  const [header, ...lines] = contents.slice(0, -1).split("\n").map((line) => JSON.parse(line) as unknown);
  assert(isRecord(header) && header.version === 1 && header.pilotSha256 === pilotSha256, "INVALID_LEDGER");
  const entries: Entry[] = [];
  let current: Run | undefined;
  for (const row of lines) {
    assert(isRecord(row) && textMatches(row.runId, ID), "INVALID_LEDGER");
    if (row.event === "start") {
      assert(!current && textMatches(row.candidate, MODEL) && ["smoke", "holdout", "full"].includes(String(row.phase)) &&
        textMatches(row.approvalSha256, HASH) && textMatches(row.setupSha256, HASH) &&
        !entries.some((entry) => entry.event === "start" && entry.runId === row.runId),
        "INVALID_LEDGER");
      current = row as Run;
    } else if (row.event === "reserve") {
      assert(current && current.runId === row.runId && boundedInteger(row.nanos, limits.totalUsd * USD),
        "INVALID_LEDGER");
      assertCapacity(entries, current, limits, row.nanos);
    } else {
      assert(row.event === "finish" && current?.runId === row.runId && typeof row.passed === "boolean" &&
        (row.usageUnavailable === undefined || row.usageUnavailable === true && !row.passed), "INVALID_LEDGER");
      current = undefined;
    }
    entries.push(row as Entry);
  }
  assert(!current, "PREVIOUS_RUN_INCOMPLETE");
  return entries;
}

function assertCapacity(entries: Entry[], run: Run, limits: Limits, nanos: number): void {
  const runs = new Map(entries.flatMap((entry) => entry.event === "start" ? [[entry.runId, entry] as const] : []));
  const reserved = entries.filter((entry) => entry.event === "reserve");
  const candidate = reserved.filter((entry) => runs.get(entry.runId)?.candidate === run.candidate);
  const smoke = candidate.filter((entry) => runs.get(entry.runId)?.phase === "smoke");
  const sum = (items: Reservation[]) => items.reduce((total, entry) => total + entry.nanos, 0);
  assert(sum(reserved) + nanos <= limits.totalUsd * USD && sum(candidate) + nanos <= limits.candidateUsd * USD &&
    candidate.length < limits.candidateAttempts && (run.phase !== "smoke" ||
      sum(smoke) + nanos <= limits.smokeUsd * USD && smoke.length < limits.smokeAttempts), "PAID_BUDGET_EXHAUSTED");
}

/** Explicit one-time provisioning. Paid execution requires an existing ledger. */
export function initializePilot(directory: string, approvedSha256: string | undefined): void {
  const pilot = readPilot(directory, approvedSha256);
  const lock = openSync(pilot.lock, "wx", 0o600);
  try {
    writeDurably(pilot.ledger, { version: 1, pilotSha256: pilot.sha }, "wx");
  } finally {
    closeSync(lock);
    unlinkSync(pilot.lock);
  }
}

export function createDirectProvider(provider: DirectProvider, key: string, options: {
  fetcher: typeof fetch; price: InferencePrice; onAttempt: (attempt: CommercialAttempt) => void;
  reserve?: (nanos: number) => () => void;
}) {
  if (provider === "anthropic") {
    const transport = new AnthropicMessagesProvider(key, options);
    return { transport, stopReason: () => undefined };
  }
  const transport = new OpenAIResponsesProvider(key, { ...options, model: LUNA_MODEL });
  return { transport, stopReason: () => transport.summary().stopReason };
}

export function openPaidEvaluation(options: {
  allowPaid: boolean; provider: DirectProvider; workload: Workload; phase: Phase;
  corpusSha256: string; benchmarkSha256: string; directory: string; approvalPath: string;
  env: Environment; fetcher: typeof fetch; onAttempt: (attempt: CommercialAttempt) => void; now?: () => number;
}) {
  const { env, phase, onAttempt, provider: vendor, workload } = options;
  assert(Object.hasOwn(DIRECT, vendor), "PROVIDER_NOT_APPROVED");
  const config = DIRECT[vendor];
  const stage = { conversation: "interpret", document: "transcribe", clinical: "clinical" }[workload];
  assert(stage, "WORKLOAD_NOT_APPROVED");
  const key = env[config.key];
  const now = options.now ?? Date.now;
  assert(options.allowPaid && env.ALLOW_PAID_LLM === "true" && env.NODE_ENV === "development" && !env.CI &&
    textMatches(key, /^[!-~]+$/u), "PAID_EVALUATION_DISABLED");
  const pilot = readPilot(options.directory, env.CARE_PLUS_PILOT_SHA256);
  const approval = readApproval(options, pilot.sha, now());
  assert(approval.model === env.CARE_PLUS_EVAL_MODEL, "MODEL_NOT_APPROVED");
  assert(typeof options.fetcher === "function", "PAID_TRANSPORT_REQUIRED");
  const lock = openSync(pilot.lock, "wx", 0o600);
  const unlock = () => { closeSync(lock); unlinkSync(pilot.lock); };
  let fatal: string | undefined;
  let inFlight = false;
  let closed = false;
  let dispatched = 0;
  let usageUnavailable = false;
  const { asOf, source, nanosPerToken: { input, cached, write30m, write12h, output } } = approval.pricing;
  const run: Run = { event: "start", runId: approval.runId, candidate: approval.model, phase,
    approvalSha256: env.CARE_PLUS_APPROVAL_SHA256!,
    setupSha256: sha256(JSON.stringify([config, workload, approval.projectId, approval.benchmarkSha256,
      asOf, source, input, cached, write30m, write12h, output])) };
  try {
    const entries = readJournal(pilot.ledger, pilot.sha, pilot.limits);
    assert(!entries.some((entry) => entry.event === "finish" && entry.usageUnavailable), "PAID_USAGE_RECONCILIATION_REQUIRED");
    assert(!entries.some((entry) => entry.runId === run.runId), "RUN_AUTHORIZATION_ALREADY_USED");
    if (phase !== "smoke") {
      const successful = new Set(entries.flatMap((entry) => entry.event === "finish" && entry.passed ? [entry.runId] : []));
      assert(entries.some((entry) => entry.event === "start" && entry.phase === "smoke" &&
        entry.setupSha256 === run.setupSha256 && successful.has(entry.runId)), "PASSED_SMOKE_REQUIRED");
    }
    // Build the approved adapter before consuming the authorization.
    const { transport, stopReason } = createDirectProvider(vendor, key, {
      price: approval.pricing.nanosPerToken,
      fetcher: async (url, init) => {
        assert(url === config.endpoint && init?.method === "POST" &&
          init.redirect === "error" && inFlight, "PAID_TRANSPORT_REJECTED");
        const headers = new Headers(init.headers);
        headers.set(vendor === "openai" ? "OpenAI-Project" : "anthropic-workspace-id", approval.projectId);
        const response = await options.fetcher(url, { ...init, headers });
        if (vendor === "anthropic" && response.ok && response.headers.get("anthropic-workspace-id") !== approval.projectId) {
          void response.body?.cancel().catch(() => {});
          throw new Error("PAID_WORKSPACE_MISMATCH");
        }
        return response;
      },
      reserve(nanos) {
        try {
          assert(!closed && !inFlight && !fatal && now() < Date.parse(approval.expiresAt), "PAID_RUN_UNAVAILABLE");
          assertCapacity(entries, run, pilot.limits, nanos);
          const entry: Reservation = { event: "reserve", runId: run.runId, nanos };
          writeDurably(pilot.ledger, entry, "a");
          entries.push(entry);
          inFlight = true;
          dispatched++;
          return () => { inFlight = false; };
        } catch (error) {
          fatal ??= error instanceof Error && error.message === "PAID_BUDGET_EXHAUSTED"
            ? error.message : "PAID_RESERVATION_FAILED";
          throw error;
        }
      },
      onAttempt(attempt) {
        if (!attempt.usage) usageUnavailable = true;
        if (attempt.outcome !== "completed" || !attempt.usage) fatal ??= "PAID_ATTEMPT_INCOMPLETE";
        onAttempt(attempt);
      }
    });
    writeDurably(pilot.ledger, run, "a");
    entries.push(run);
    const provider: ConversationProvider = {
      async infer(request, signal) {
        assert(request.stage === stage, "WORKLOAD_NOT_APPROVED");
        return transport.infer(request, signal);
      }
    };
    return {
      provider,
      metadata: { runId: run.runId, model: approval.model, provider: vendor, workload, pricingAsOf: approval.pricing.asOf,
        approvalSha256: run.approvalSha256, pilotSha256: pilot.sha, limits: pilot.limits },
      stopReason: () => stopReason() ?? fatal,
      finish(passed: boolean) {
        assert(!closed && !inFlight, "PAID_RUN_UNAVAILABLE");
        closed = true;
        // If persisting the close fails, retain the lock for operator reconciliation.
        writeDurably(pilot.ledger, { event: "finish", runId: run.runId,
          passed: passed && dispatched > 0 && !fatal && !stopReason(), ...(usageUnavailable ? { usageUnavailable: true } : {}) }, "a");
        unlock();
      }
    };
  } catch (error) {
    unlock();
    throw error;
  }
}
