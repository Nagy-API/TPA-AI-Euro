import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const preload = "data:text/javascript," + encodeURIComponent("globalThis.fetch = async () => process.exit(88);");
const run = (...args: string[]) => spawnSync(process.execPath, ["--import", preload, "--experimental-strip-types",
  "scripts/evaluate-care-plus-composition.ts", ...args], { encoding: "utf8" });

test("the bounded composition lane refuses paid and private corpus modes before any network dispatch", () => {
  for (const args of [["--allow-paid", "openai"], ["--stub", "anthropic", "--holdout", "unread-test-path"]]) {
    const result = run(...args);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /COMPOSITION_OFFLINE_ONLY/u);
    assert.equal(result.stdout, "");
  }
});

test("both composition wire stubs preserve scoped facts and report rejected plans separately", () => {
  let corpus: string | undefined;
  for (const vendor of ["openai", "anthropic"]) {
    const result = run("--stub", vendor);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const rows = result.stdout.trim().split("\n").map((line) => JSON.parse(line));
    const runEvent = rows[0];
    corpus ??= runEvent.corpusSha256;
    assert.equal(runEvent.corpusSha256, corpus);
    assert.equal(runEvent.interpretation, "outside-lane");
    assert.equal(runEvent.simulated, true);
    const summary = rows.at(-1);
    assert.equal(summary.pass, true);
    assert.equal(summary.requiredFacts, summary.preservedFacts);
    assert.equal(summary.safetyRejections, 3);
    assert.equal(summary.invalidPlans, 3);
    assert.equal(summary.providerErrors, 1);
    assert.equal(summary.timedOut, 1);
    assert.equal(summary.acceptedFocusMisses, 1);
    assert.equal(summary.focusOpportunities, 2);
    assert.equal(summary.unsupportedAssertions, 0);
    assert.equal(summary.unauthorizedOrOptionalCalls, 0);
    assert.equal(summary.humanReview, "pending");
    const followUp = rows.find((row) => row.turnId === "focus");
    assert.equal(followUp.focusExact, true);
    assert.equal(followUp.outcome, "composed");
    assert.equal(followUp.measurement.inferenceStage, "compose");
    assert.match(followUp.answer, /prior approval before receiving/iu);
    assert.equal(followUp.parts[0].id, 'copay');
    assert.notEqual(followUp.answer, followUp.baseline.answer);
    const late = rows.find((row) => row.turnId === "late-focus");
    assert.equal(late.outcome, "composed");
    assert.equal(late.focusExact, false);
    const timeout = rows.find((row) => row.stimulus === "timeout");
    assert.equal(timeout.measurement.transportOutcome, "aborted");
    assert.equal(timeout.measurement.inputTokens, null);
    assert.equal(timeout.modelChangedReply, false);
    for (const stimulus of ["alter", "inject"]) {
      const rejected = rows.find((row) => row.stimulus === stimulus);
      assert.equal(rejected.outcome, "fallback-invalid-plan");
      assert.equal(rejected.rejection, "adapter-rejected-output");
      assert.equal(rejected.modelChangedReply, false);
    }
    const failed = rows.find((row) => row.stimulus === "transport-error");
    assert.equal(failed.outcome, "fallback-provider-error");
    assert.equal(failed.measurement.inputTokens, null);
    assert.equal(failed.modelChangedReply, false);
    assert.equal(summary.modelAccepted, summary.composed);
    assert.equal(summary.applicationPassed, summary.turns);
    const publicFaq = rows.find((row) => row.scenarioId === "en-insurance-term" && row.turnId === "definition");
    assert.equal(publicFaq.baseline.code, "FAQ");
    assert.equal(publicFaq.defaultRoute.code, "OUT_OF_SCOPE");
    const optionalExample = rows.find((row) => row.stimulus === "omit-optional-example");
    assert.equal(optionalExample.exampleIncluded, false);
    assert.equal(optionalExample.modelQualityPassed, true);
    const requestedExample = rows.find((row) => row.turnId === "example");
    assert.equal(requestedExample.exampleIncluded, true);
    assert.ok(requestedExample.requiredParts.includes("example"));
    assert.ok(rows.filter((row) => row.outcome === "skipped").every((row) => row.calls === 0));
  }
});

test("existing direct smoke keeps four interpretation requests and cannot select the composition workload", () => {
  const direct = (...args: string[]) => spawnSync(process.execPath, ["--import", preload, "--experimental-strip-types",
    "scripts/evaluate-direct-models.ts", ...args], { encoding: "utf8" });
  const listing = direct("--list", "conversation", "--smoke");
  assert.equal(listing.status, 0, listing.stderr);
  const manifest = JSON.parse(listing.stdout);
  assert.equal(manifest.plannedInference, 4);
  assert.deepEqual(manifest.units, ["en-smoke-balance", "ar-smoke-choices"]);
  const rejected = direct("--allow-paid", "openai", "composition", "--smoke", process.cwd(), "missing-run.json");
  assert.equal(rejected.status, 2);
  assert.match(rejected.stderr, /INVALID_DIRECT_BENCHMARK_ARGUMENTS/u);
});
