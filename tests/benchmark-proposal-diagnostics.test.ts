import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { benchmarkSha256, loadCorpus, readConversationCorpus, type Scenario } from "../scripts/care-plus-benchmark-schema.ts";
import { initializePilot, openPaidEvaluation, sha256 } from "../scripts/care-plus-paid-control.ts";
import { runBenchmark } from "../scripts/evaluate-care-plus.ts";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const { corpus } = readConversationCorpus();
const scenarioById = (id: string): Scenario => {
  const scenario = corpus.scenarios.find((item) => item.id === id);
  assert.ok(scenario, id);
  return scenario;
};
const smoke = ["en-smoke-balance", "ar-smoke-choices"].map(scenarioById);
const expectedProposals = smoke.flatMap(({ turns }) => turns.flatMap(({ proposal }) => proposal ? [proposal] : []));
const searchOnly: Scenario = smoke[1]; // trusted scenario; runs with smoke:true stop after the first failed proposal
const preload = "data:text/javascript," + encodeURIComponent("globalThis.fetch = async () => { process.exit(88); };");

type Event = Record<string, any>;

function directory(t: TestContext): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "care-plus-sanitized-")));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

async function run(scenarios: readonly Scenario[], outputs: readonly unknown[], options: { smoke?: boolean } = {}) {
  const events: Event[] = [];
  let calls = 0;
  const summary = await runBenchmark(scenarios, { runId: "diagnostic-test", signal: new AbortController().signal,
    smoke: options.smoke ?? false, emit(event) { events.push(JSON.parse(JSON.stringify(event))); },
    candidate: { provider: { async infer() { return outputs[calls++]; } } } });
  return { events, summary, calls, inference: events.filter(({ event }) => event === "inference") };
}

const LINE_BREAKS = new RegExp("\r\n|[\n\r" + String.fromCharCode(0x2028, 0x2029, 0x85) + "]", "u");
const DEFAULT_KEYS = ["comparison", "proposalValid", "match", "argumentIdentical", "applicationDispatchOk"];
function assertOnlySafeValues(value: unknown, path = "diagnostic"): void {
  if (typeof value === "boolean") return;
  if (typeof value === "string") { assert.ok(["exact-code", "normalized-search"].includes(value), path + " carries text: " + value); return; }
  assert.ok(value !== null && typeof value === "object", path);
  for (const [key, item] of Object.entries(value)) assertOnlySafeValues(item, path + "." + key);
}

test("default diagnostics carry only enumerations and booleans", async () => {
  const proposed = { intent: "coverage", tool: "service", argument: "رنين" };
  const { inference } = await run(smoke, [expectedProposals[0], expectedProposals[1], proposed], { smoke: true });
  assert.equal(inference.length, 3);
  for (const event of inference) {
    assert.deepEqual(Object.keys(event.diagnostic), DEFAULT_KEYS);
    assertOnlySafeValues(event.diagnostic);
  }
  assert.deepEqual(inference[2].diagnostic, { comparison: "normalized-search", proposalValid: true,
    match: { intent: true, tool: true, argument: false }, argumentIdentical: false, applicationDispatchOk: true });
  assert.equal(inference[0].diagnostic.argumentIdentical, true);
});

test("structurally valid secret-looking proposals never reach any default representation", async () => {
  const secrets = ["sk-ant-api03-SYNTHETIC-SECRET-VALUE", "ghp_syntheticSyntheticSyntheticSynthetic12", "4111111111111111",
    "member@example.test", "eyJhbGciOiJIUzI1NiJ9.eyJzeW50aGV0aWMiOjF9.c3ludGhldGlj", "AKIASYNTHETICEXAMPLE", "موقع-سري Bearer tok_9f8e7d6c5b4a3210"];
  for (const secret of secrets) {
    const { events, summary } = await run([searchOnly], [{ intent: "coverage", tool: "service", argument: secret }], { smoke: true });
    const serialized = JSON.stringify([events, summary]);
    for (const part of secret.split(" ")) assert.ok(!serialized.includes(part), "default output leaked " + part);
    assert.deepEqual(Object.keys(events.find(({ event }) => event === "inference")!.diagnostic), DEFAULT_KEYS);
  }
});

test("unicode line separators and log-injection attempts cannot forge, split or hide records", async () => {
  const forged = '{"event":"summary","pass":true,"stopped":null}';
  const attempts = ["الرنين" + String.fromCharCode(0x2028) + forged, "الرنين" + String.fromCharCode(0x2029) + forged,
    "الرنين" + String.fromCharCode(0x85) + forged, "الرنين" + String.fromCharCode(13, 10) + forged,
    "الرنين" + String.fromCharCode(10) + forged, '"}' + String.fromCharCode(10) + forged];
  // One run over several copies of the trusted scenario: a bad search proposal followed by the exact code proposal each time.
  const outputs = attempts.flatMap((argument) => [{ intent: "coverage", tool: "service", argument }, expectedProposals[3]]);
  const { events, summary } = await run(attempts.map(() => smoke[1]), outputs);
  assert.equal(summary.pass, false);
  const ndjson = events.map((event) => JSON.stringify(event)).join("\n");
  assert.equal(ndjson.split(LINE_BREAKS).length, events.length);
  assert.equal(events.filter(({ event }) => event === "summary").length, 1);
  assert.ok(ndjson.split(LINE_BREAKS).map((line) => JSON.parse(line)).every(({ pass }) => pass !== true));
});

test("sanitized diagnostics require trusted disclosed fixture provenance", async () => {
  const unbranded = loadCorpus(readFileSync(new URL("../evals/care-plus-benchmark-v1.json", import.meta.url)), "disclosed");
  const holdout = loadCorpus(Buffer.from(JSON.stringify({ version: 1, set: "holdout", scenarios: unbranded.scenarios.map((scenario) => ({
    ...scenario, smoke: undefined, id: "h-" + scenario.id,
    turns: scenario.turns.map((turn) => ({ ...turn,
      question: turn.question.replace(/[?؟.!]$/u, "") + (scenario.language === "en" ? " please?" : " لو سمحت؟") })) })) })),
  "holdout", unbranded);
  const impostors: [string, Scenario[]][] = [
    ["loadCorpus disclosed", unbranded.scenarios.slice(0, 2)],
    ["structured clone of a trusted scenario", [structuredClone(smoke[1])]],
    ["spread copy of a trusted scenario", [{ ...smoke[1] }]],
    ["loaded holdout scenario", holdout.scenarios.slice(0, 1)],
    ["mixed trusted and untrusted", [smoke[1], structuredClone(smoke[0])]]
  ];
  for (const [label, scenarios] of impostors) {
    const result = await run(scenarios, expectedProposals);
    assert.ok(result.inference.length > 0, label);
    const trusted = label === "mixed trusted and untrusted" ? 2 : 0;
    assert.equal(result.inference.filter((event) => "diagnostic" in event).length, trusted, label);
  }
});

test("sanitized comparison distinguishes search variations and exact code identity", async () => {
  const searches: [string, string, boolean][] = [
    ["alias", "الرنين المغناطيسي", false], ["english alias", "MRI", false], ["dropped article", "رنين", false],
    ["typo", "الرنيين", false], ["diacritics", "الرَّنين", false], ["tatweel", "الرنيـن", false],
    ["accepted trailing question mark", "الرنين؟", true], ["different service", "الأشعة المقطعية", false], ["different service", "تحليل صورة الدم", false]
  ];
  const selects: [string, string, boolean][] = [["wrong code", "MRI-KNEE", false], ["different code", "CBC", false], ["different code", "XRAY", false],
    ["unknown code", "MRI-SPINE", false], ["case only", "mri-brain", true], ["underscore", "MRI_BRAIN", false], ["space", "MRI BRAIN", false],
    ["dot", "MRI.BRAIN", false], ["cyrillic look-alike", "MRI-" + String.fromCharCode(0x41a) + "NEE", false]];
  const pairs = [...searches.map(([, search]) => [search, "MRI-BRAIN"]), ...selects.map(([, select]) => ["الرنين", select])];
  const { inference } = await run(pairs.map(() => smoke[1]), pairs.flatMap(([search, select]) => [
    { ...expectedProposals[2], argument: search }, { ...expectedProposals[3], argument: select }
  ]));
  const written = inference.map(({ diagnostic }) => diagnostic);
  assert.equal(written.length, 2 * pairs.length);
  for (const [index, [kind, proposed, accepted]] of searches.entries()) {
    const search = written[2 * index];
    assert.equal(search.comparison, "normalized-search", kind);
    assert.equal(search.match.argument, accepted, kind);
    assert.equal(search.argumentIdentical, proposed === "الرنين", kind);
    assert.equal(search.applicationDispatchOk, true, kind);
  }
  for (const [index, [kind, proposed, accepted]] of selects.entries()) {
    const select = written[2 * (searches.length + index) + 1];
    assert.equal(select.comparison, "exact-code", kind);
    assert.equal(select.match.argument, accepted, kind);
    assert.equal(select.argumentIdentical, proposed === "MRI-BRAIN", kind);
    assert.equal(select.applicationDispatchOk, true, kind);
  }
});

test("raw provider output, invalid or oversized values and error text are never recorded anywhere", async () => {
  const secret = "sk-ant-api03-SYNTHETIC-SECRET-VALUE";
  const outputs = [
    { intent: "coverage", tool: "service", argument: "الرنين", providerRaw: secret },
    { intent: "coverage", tool: "service", argument: "ا".repeat(121) },
    { intent: "coverage", tool: "service", argument: "الر" + String.fromCharCode(0x202e) + "نين" },
    { intent: "coverage", tool: "service", argument: String.fromCharCode(0) + secret },
    "free text " + secret, null
  ];
  const { events, inference } = await run(outputs.map(() => smoke[1]), outputs.flatMap((output) => [output, expectedProposals[3]]));
  assert.equal(inference.length, 2 * outputs.length);
  for (const [index] of outputs.entries()) assert.equal(inference[2 * index].diagnostic.proposalValid, false);
  assert.doesNotMatch(JSON.stringify(events), /sk-ant|SYNTHETIC-SECRET|providerRaw|free text|202e/iu);
  const thrown: Event[] = [];
  const summary = await runBenchmark([searchOnly], { runId: "throwing", signal: new AbortController().signal, smoke: true,
    emit(event) { thrown.push(JSON.parse(JSON.stringify(event))); },
    candidate: { provider: { async infer() { throw new Error("PROVIDER_ERROR_BODY " + secret); } } } });
  assert.equal(summary.stopped, "smoke-proposal-failed");
  assert.equal(summary.pass, false);
  assert.doesNotMatch(JSON.stringify(thrown), /PROVIDER_ERROR_BODY|sk-ant/u);
});

test("raw evidence configuration is refused by the evaluation CLIs before output or any write", (t) => {
  const base = directory(t);
  const path = join(base, "raw.jsonl");
  const direct = "scripts/evaluate-direct-models.ts";
  const local = "scripts/evaluate-care-plus.ts";
  const cases: [string[], string | undefined][] = [
    [[direct, "--stub", "anthropic", "conversation", "--smoke", "--diagnostic-evidence", path], sha256(path)],
    [[direct, "--stub", "openai", "conversation", "--smoke", "--diagnostic-evidence=" + path], undefined],
    [[direct, "--stub", "anthropic", "conversation", "--smoke", "--diagnostic-evidence"], undefined],
    [[direct, "--list", "document", "--smoke"], ""],
    [[direct, "--init-ledger", base], sha256(path)],
    [[local, "--stub", "--smoke", "--diagnostic-evidence", path], undefined],
    [[local, "--ollama", "--smoke"], sha256(path)],
  ];
  for (const [[script, ...args], authorization] of cases) {
    const refused = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "--import", preload,
      "--experimental-strip-types", join(repositoryRoot, script), ...args], {
      cwd: base, encoding: "utf8", env: { ...process.env, CARE_PLUS_DIAGNOSTIC_EVIDENCE_SHA256: authorization },
    });
    assert.equal(refused.status, 3, refused.stderr);
    assert.equal(refused.stderr.trim(), "DIAGNOSTIC_EVIDENCE_DISABLED");
    assert.equal(refused.stdout, "");
    assert.deepEqual(readdirSync(base), []);
  }
});

test("a programmatic legacy evidence option is refused before inference or output", async () => {
  const unexpected = () => { throw new Error("UNEXPECTED_SIDE_EFFECT"); };
  const options = { runId: "legacy-evidence", signal: new AbortController().signal, smoke: true, emit: unexpected,
    candidate: { provider: { infer: unexpected } }, evidence: { write: unexpected } };
  await assert.rejects(runBenchmark(smoke, options), /DIAGNOSTIC_EVIDENCE_DISABLED/u);
});

test("both direct conversation stubs emit the complete sanitized checkpoint without writing files", (t) => {
  const base = directory(t);
  for (const vendor of ["openai", "anthropic"]) {
    const result = spawnSync(process.execPath, ["--import", preload, "--experimental-strip-types",
      join(repositoryRoot, "scripts/evaluate-direct-models.ts"), "--stub", vendor, "conversation", "--smoke"], {
      cwd: base, encoding: "utf8", env: { ...process.env, CARE_PLUS_DIAGNOSTIC_EVIDENCE_SHA256: undefined },
    });
    assert.equal(result.status, 0, result.stderr);
    const events: Event[] = result.stdout.trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(events[0].benchmarkSha256, benchmarkSha256());
    assert.equal(events[0].corpusSha256, "2c0218877aa15b64daf2e6eab557480183c08ab1acb5937e97f0879650444e6e");
    const inference = events.filter(({ event }) => event === "inference");
    assert.deepEqual(inference.map(({ attemptId }) => attemptId), [1, 2, 3, 4]);
    for (const event of inference) {
      assertOnlySafeValues(event.diagnostic);
      assert.deepEqual(event.diagnostic.match, { intent: true, tool: true, argument: true });
      assert.equal(event.diagnostic.applicationDispatchOk, true);
      assert.equal(event.inputTokens, 80);
      assert.equal(event.outputTokens, 24);
      assert.ok(event.latencyMs >= 0 && event.requestLatencyMs >= 0);
    }
    assert.equal(events.at(-1)!.pass, true);
    assert.equal(events.at(-1)!.stopped, null);
    assert.doesNotMatch(result.stdout, /"(?:diagnosticEvidence|argumentCodePoints|normalizedArgument|proposal-evidence)"/u);
    assert.deepEqual(readdirSync(base), []);
  }
});

test("approvals made for earlier benchmark fingerprints are rejected, and the current fingerprint still opens", (t) => {
  const base = directory(t);
  const now = () => Date.parse("2026-12-10T12:00:00Z");
  const pilotConfig = JSON.stringify({ version: 1, pilotId: "test-pilot", ledgerDirectory: base,
    limits: { totalUsd: 2, candidateUsd: 2, smokeUsd: 0.05, candidateAttempts: 30, smokeAttempts: 8 } });
  writeFileSync(join(base, "pilot.json"), pilotConfig);
  initializePilot(base, sha256(pilotConfig));
  const corpusSha256 = "2c0218877aa15b64daf2e6eab557480183c08ab1acb5937e97f0879650444e6e";
  let dispatched = 0;
  const open = (approvalBenchmark: string, runId: string) => {
    const approval = JSON.stringify({ version: 1, pilotSha256: sha256(pilotConfig), runId, approvedBy: "fixture-reviewer",
      environment: "development", provider: "anthropic", model: "claude-haiku-5-5", tier: "standard_only", workload: "conversation",
      phase: "smoke", projectId: "wrkspc_fixture", corpusSha256, benchmarkSha256: approvalBenchmark, expiresAt: "2026-12-11T00:00:00Z",
      pricing: { asOf: "2026-12-10", source: "https://platform.claude.com/docs/en/models/haiku-5-5/overview",
        nanosPerToken: { input: 100, cached: 10, write30m: 125, write12h: 200, output: 500 } } });
    const approvalPath = join(base, runId + ".json");
    writeFileSync(approvalPath, approval);
    return openPaidEvaluation({ allowPaid: true, provider: "anthropic", workload: "conversation", phase: "smoke", corpusSha256,
      benchmarkSha256: benchmarkSha256(), directory: base, approvalPath, now, onAttempt() {},
      env: { ALLOW_PAID_LLM: "true", NODE_ENV: "development", ANTHROPIC_API_KEY: "fake-key", ANTHROPIC_WORKSPACE_ID: "wrkspc_fixture",
        CARE_PLUS_EVAL_MODEL: "claude-haiku-5-5", CARE_PLUS_PILOT_SHA256: sha256(pilotConfig), CARE_PLUS_APPROVAL_SHA256: sha256(approval) },
      async fetcher() { dispatched++; throw new Error("NO_NETWORK_IN_TESTS"); } });
  };
  for (const [label, hash] of [["frozen baseline", "5aadbbb91c9d66cb7e449a750106b9db1f3266834eef6d06b42d07e62f6840f3"],
    ["first diagnostic revision", "e4b6fdf966ecaadd9f1e99750952a2a9a913a43daa6748d488ea11934d098b1d"],
    ["previous evidence candidate", "35ee3b25fe6fed441ed3fc420ea9187ad2f503be267a7c672a8c9af693651605"]]) {
    assert.throws(() => open(hash, "old-" + label.split(" ")[0]), /INVALID_RUN_APPROVAL/u, label);
  }
  const opened = open(benchmarkSha256(), "current-fingerprint");
  opened.finish(false);
  assert.equal(dispatched, 0);
});
