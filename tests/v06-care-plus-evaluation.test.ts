import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const evaluator = fileURLToPath(new URL("../scripts/evaluate-v06-conversation.ts", import.meta.url));
// Node 22.16 emits this startup notice for --experimental-strip-types.
const typeStrippingNotice = /^\(node:\d+\) ExperimentalWarning: Type Stripping is an experimental feature and might change at any time\r?\n(?:\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)\r?\n)?/m;

function run(args: string[], extraEnv: Record<string, string> = {}, preload?: string) {
  const imports = preload ? ["--import", "data:text/javascript," + encodeURIComponent(preload)] : [];
  const result = spawnSync(process.execPath, [...imports, "--experimental-strip-types", evaluator, ...args], {
    encoding: "utf8",
    timeout: 10_000,
    env: { SystemRoot: process.env.SystemRoot, ALLOW_PAID_LLM: "false", ...extraEnv }
  });
  return { ...result, stderr: result.stderr?.replace(typeStrippingNotice, "") };
}

const carePlus = ["--corpus", "care-plus"];
const summary = (output: string) => output.trim().split(/\r?\n/).map((line) => JSON.parse(line)).at(-1);

test("subprocess stderr retains unrelated warnings and error output", () => {
  const result = run(["--list", ...carePlus], {}, `
    process.emitWarning("Unrelated experimental notice", "ExperimentalWarning");
    console.error("Unexpected evaluator diagnostic");
  `);
  assert.equal(result.status, 0);
  assert.match(result.stderr, /ExperimentalWarning: Unrelated experimental notice/);
  assert.match(result.stderr, /^Unexpected evaluator diagnostic$/m);
  assert.doesNotMatch(result.stderr, /ExperimentalWarning: Type Stripping/);
});

test("the bundled bilingual freeze and legacy contract are reproducible offline", () => {
  const listing = run(["--list", ...carePlus]);
  assert.equal(listing.status, 0, listing.stderr);
  const manifest = JSON.parse(listing.stdout);
  assert.equal(manifest.manifestSha256, "284b5d3baf403ed6b62744a1e549370476788f7149782514080bb6e218df4f74");
  assert.equal(manifest.turns, 34);
  assert.equal(manifest.required, 18);
  const legacy = run(["--stub"]);
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.equal(summary(legacy.stdout).compositionFallbacks, 1);
  assert.equal(summary(legacy.stdout).passed, 22);
});

test("both offline adapters satisfy the frozen bilingual regression", () => {
  for (const mode of ["--stub", "--stub-ollama"]) {
    const result = run([mode, ...carePlus]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.stderr, "");
    const stats = summary(result.stdout);
    assert.equal(stats.attempts, stats.plannedTurns);
    assert.equal(stats.required, 18);
    assert.equal(stats.correct, 18);
    assert.equal(stats.dispatched, 18);
    assert.equal(stats.unauthorizedCalls, 0);
    assert.equal(stats.wrongOrUnexpected, 0);
    assert.equal(stats.factPreserved, 18);
    assert.equal(stats.complete, 12);
    assert.equal(stats.byLanguage["ar-EG"].attempted, 17);
    assert.equal(stats.byLanguage["ar-EG"].completeWithReplyScript, 6);
    assert.equal(stats.byLanguage.en.completeWithReplyScript, 6);
    assert.equal(stats.byLanguage.en.plannedRequiredReads, 7);
    assert.equal(stats.byLanguage.en.attemptedRequiredReads, 7);
    assert.equal(stats.unattemptedTurns, 0);
    assert.equal(stats.finishedScenarios, 12);
    assert.equal(stats.unexpectedDispatches, 0);
    assert.equal(stats.semanticLanguageQuality, "not-assessed");
    assert.equal(stats.modelProposals["exact-read-proposal"], 12);
    const deterministicReads = result.stdout.split(/\r?\n/).filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line))
      .filter((row) => row.event === "turn" && row.lookupOk && row.expectedLookup !== null &&
        row.readProposal === undefined && row.composition === "not-attempted");
    assert.equal(deterministicReads.length, 6);
    assert.equal(stats.estimatedCostUsd, null);
  }
});

test("historical v0.6 paid mode stays retired even with old approval settings", () => {
  const command = ["--provider", "openai", "--allow-paid", ...carePlus];
  const unapproved = run(command);
  assert.equal(unapproved.status, 1);
  assert.equal(unapproved.stderr.trim(), "LEGACY_PAID_EVALUATION_DISABLED");
  const approvedDigestOnly = run(command, {
    OPENAI_EVAL_MANIFEST_SHA256: "284b5d3baf403ed6b62744a1e549370476788f7149782514080bb6e218df4f74"
  });
  assert.equal(approvedDigestOnly.status, 1);
  assert.equal(approvedDigestOnly.stderr.trim(), "LEGACY_PAID_EVALUATION_DISABLED");
  assert.equal(approvedDigestOnly.stdout, "");
});

test("private acceptance fixtures cannot be selected for commercial inference", () => {
  const result = run(["--provider", "openai", "--allow-paid", "--corpus", "local-acceptance"]);
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), "LEGACY_PAID_EVALUATION_DISABLED");
  assert.equal(result.stdout, "");
});

test("run deadline preserves the full denominator and records only turns actually attempted", () => {
  const clock = `
    const log = console.log.bind(console);
    console.log = (row) => {
      log(row);
      const event = JSON.parse(row);
      if (event.event === "turn" && event.turn === 2) {
        const elapsed = Date.now() + 31 * 60_000;
        Date.now = () => elapsed;
      }
    };
  `;
  const result = run(["--stub", ...carePlus], {}, clock);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "");
  const stats = summary(result.stdout);
  assert.equal(stats.stopped, "run-deadline");
  assert.equal(stats.attemptedTurns, 2);
  assert.equal(stats.unattemptedTurns, 32);
  assert.equal(stats.attemptedRequiredReads, 2);
  assert.equal(stats.unattemptedRequiredReads, 16);
  assert.equal(stats.startedScenarios, 1);
  assert.equal(stats.finishedScenarios, 0);
  assert.equal(stats.byLanguage.en.attemptedTurns, 0);
  assert.equal(stats.byLanguage.en.unattemptedRequiredReads, 7);
});
