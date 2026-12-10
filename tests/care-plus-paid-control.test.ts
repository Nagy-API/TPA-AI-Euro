import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { initializePilot, openPaidEvaluation, sha256 } from "../scripts/care-plus-paid-control.ts";
import { benchmarkSha256, interpretRequest, readConversationCorpus } from "../scripts/care-plus-benchmark-schema.ts";

const now = () => Date.parse("2026-12-07T08:00:00Z");
const corpus = sha256("fictional-disclosed");
const benchmark = sha256("fictional-protocol");
const defaultLimits = { totalUsd: 5, candidateUsd: 2, smokeUsd: 0.50, candidateAttempts: 60, smokeAttempts: 12 };
type Open = Parameters<typeof openPaidEvaluation>[0];
const signal = () => new AbortController().signal;
const request = interpretRequest("What is my policy tier?");

function providerResponse(model: string, usage = true) {
  return Response.json({ model, status: "completed", service_tier: "default",
    usage: usage ? { input_tokens: 30, input_tokens_details: { cached_tokens: 0 },
      output_tokens: 12, output_tokens_details: { reasoning_tokens: 0 } } : undefined,
    output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text",
      text: '{"intent":"policy-fact","tool":"policy","argument":"tierName"}' }] }] });
}

function pilot(t: TestContext, overrides: Partial<typeof defaultLimits> = {}) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "care-plus-test-")));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const ledger = join(directory, "ledger.ndjson");
  const approvalPath = join(directory, "run.json");
  const pilotConfig = JSON.stringify({ version: 1, pilotId: "test-pilot", ledgerDirectory: directory,
    limits: { ...defaultLimits, ...overrides } });
  writeFileSync(join(directory, "pilot.json"), pilotConfig);
  const pilotSha = sha256(pilotConfig);
  initializePilot(directory, pilotSha);
  let calls = 0;
  let usage = true;
  const options: Open = {
    allowPaid: true, provider: "openai", workload: "conversation", phase: "smoke", corpusSha256: corpus, benchmarkSha256: benchmark, directory, approvalPath, now,
    env: {}, onAttempt() {},
    async fetcher(_url, init) {
      calls++;
      const request = new Request("https://api.openai.com/v1/responses", init);
      const body = await request.json() as { model: string };
      assert.equal(request.headers.get("OpenAI-Project"), "proj_test_fixture");
      assert.equal(request.redirect, "error");
      assert.match(readFileSync(ledger, "utf8").trimEnd().split("\n").at(-1) ?? "", /"event":"reserve"/u);
      return providerResponse(body.model, usage);
    }
  };
  function approve(runId: string, overrides: object = {}, envOverrides: Open["env"] = {}): Open {
    const approval = { version: 1, pilotSha256: pilotSha, runId, approvedBy: "fixture-reviewer", environment: "development",
      provider: "openai", model: "gpt-6-luna", tier: "default", workload: "conversation", phase: "smoke", projectId: "proj_test_fixture",
      corpusSha256: corpus, benchmarkSha256: benchmark, expiresAt: "2026-12-08T00:00:00Z",
      pricing: { asOf: "2026-12-07", source: "https://openai.com/api/pricing/",
        nanosPerToken: { input: 500, cached: 100, write30m: 1000, write12h: 1000, output: 1000 } }, ...overrides };
    const json = JSON.stringify(approval);
    writeFileSync(approvalPath, json);
    return { ...options, env: {
      ALLOW_PAID_LLM: "true", NODE_ENV: "development", OPENAI_API_KEY: "fake-key", CARE_PLUS_EVAL_MODEL: "gpt-6-luna",
      OPENAI_PROJECT_ID: "proj_test_fixture", CARE_PLUS_PILOT_SHA256: pilotSha, CARE_PLUS_APPROVAL_SHA256: sha256(json), ...envOverrides
    } };
  }
  function approveAnthropic(runId: string, overrides: object = {}, envOverrides: Open["env"] = {}): Open {
    const options = approve(runId, { provider: "anthropic", model: "claude-haiku-5-5", tier: "standard_only",
      projectId: "wrkspc_fixture", pricing: { asOf: "2026-12-07", source: "https://platform.claude.com/docs/en/models/haiku-5-5/overview",
        nanosPerToken: { input: 500, cached: 100, write30m: 1000, write12h: 1000, output: 1000 } }, ...overrides },
    { ANTHROPIC_API_KEY: "fake-key", ANTHROPIC_WORKSPACE_ID: "wrkspc_fixture",
      CARE_PLUS_EVAL_MODEL: "claude-haiku-5-5", ...envOverrides });
    return { ...options, provider: "anthropic", async fetcher(url, init) {
      calls++;
      const wire = new Request(url, init);
      assert.equal(wire.url, "https://api.anthropic.com/v1/messages");
      assert.equal(wire.headers.get("anthropic-workspace-id"), "wrkspc_fixture");
      assert.equal(wire.redirect, "error");
      assert.match(readFileSync(ledger, "utf8").trimEnd().split("\n").at(-1) ?? "", /"event":"reserve"/u);
      return Response.json({ type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn",
        usage: { input_tokens: 30, output_tokens: 12, service_tier: "standard" },
        content: [{ type: "text", text: '{"intent":"policy-fact","tool":"policy","argument":"tierName"}' }] },
      { headers: { "anthropic-workspace-id": "wrkspc_fixture" } });
    } };
  }
  return { approve, approveAnthropic, calls: () => calls, unknownUsage: () => { usage = false; }, ledger, directory, pilotSha };
}

test("all unauthorized paid configurations are rejected before fake fetch", (t) => {
  const setup = pilot(t);
  const options = setup.approve("rejected");
  const rejected = [
    { ...options, allowPaid: false }, { ...options, env: { ...options.env, ALLOW_PAID_LLM: undefined } },
    { ...options, env: { ...options.env, NODE_ENV: "production" } }, { ...options, env: { ...options.env, CI: "true" } },
    { ...options, env: { ...options.env, CARE_PLUS_APPROVAL_SHA256: undefined } },
    { ...options, env: { ...options.env, CARE_PLUS_PILOT_SHA256: "0".repeat(64) } },
    { ...options, env: { ...options.env, CARE_PLUS_EVAL_MODEL: "wrong-model" } },
    { ...options, env: { ...options.env, OPENAI_PROJECT_ID: "proj_wrong" } },
    { ...options, corpusSha256: sha256("wrong-corpus") }, { ...options, benchmarkSha256: sha256("wrong-benchmark") },
    { ...options, phase: "holdout" as const }
  ];
  for (const entry of rejected) assert.throws(() => openPaidEvaluation(entry), /APPROV|DISABLED/u);
  assert.throws(() => openPaidEvaluation(setup.approve("other-provider", { provider: "anthropic" })), /INVALID_RUN_APPROVAL/u);
  assert.throws(() => openPaidEvaluation(setup.approve("expired", { expiresAt: "2026-12-07T07:00:00Z" })), /INVALID_RUN_APPROVAL/u);
  assert.throws(() => openPaidEvaluation(setup.approve("unpriced", { pricing: null })), /INVALID_RUN_APPROVAL/u);
  assert.throws(() => openPaidEvaluation(setup.approve("bad-price", { pricing: { asOf: "2026-10-01" } })), /INVALID_PRICING/u);
  assert.equal(setup.calls(), 0);
  assert.equal(readFileSync(setup.ledger, "utf8").trim().split("\n").length, 1);
});

test("smoke spending survives reopen and exhaustion rejects before dispatch", async (t) => {
  const setup = pilot(t, { smokeUsd: 0.003 });
  const first = openPaidEvaluation(setup.approve("first"));
  await first.provider.infer(request, signal());
  first.finish(true);
  assert.throws(() => openPaidEvaluation(setup.approve("first")), /RUN_AUTHORIZATION_ALREADY_USED/u);
  const second = openPaidEvaluation(setup.approve("second"));
  await assert.rejects(second.provider.infer(request, signal()), /PAID_BUDGET_EXHAUSTED/u);
  second.finish(false);
  assert.equal(setup.calls(), 1);
});

test("an unaccounted attempt blocks new authorizations on the same ledger despite spare budget", async (t) => {
  const setup = pilot(t, { smokeAttempts: 2 });
  setup.unknownUsage();
  const first = openPaidEvaluation(setup.approve("first"));
  await assert.rejects(first.provider.infer(request, signal()), /OPENAI_UNEXPECTED_USAGE/u);
  assert.ok(first.stopReason());
  first.finish(true);
  assert.throws(() => openPaidEvaluation(setup.approve("second")), /PAID_USAGE_RECONCILIATION_REQUIRED/u);
  assert.equal(setup.calls(), 1);
  assert.match(readFileSync(setup.ledger, "utf8"), /"passed":false/u);
});

test("both approved adapters reject missing, null and malformed accounting before returning a result", async (t) => {
  for (const vendor of ["openai", "anthropic"] as const) {
    for (const kind of ["missing", "null", "malformed", "valid"] as const) {
      const setup = pilot(t);
      const options = vendor === "openai" ? setup.approve("accounting") : setup.approveAnthropic("accounting");
      const events: Parameters<Open["onAttempt"]>[0][] = [];
      const run = openPaidEvaluation({ ...options, onAttempt: (event) => events.push(event), async fetcher(url, init) {
        const result = await options.fetcher(url, init);
        const body = await result.json() as Record<string, unknown>;
        if (kind === "missing") delete body.usage;
        if (kind === "null") body.usage = null;
        if (kind === "malformed") body.usage = { input_tokens: 30, output_tokens: "12" };
        return Response.json(body, { headers: result.headers });
      } });
      if (kind === "valid") {
        assert.deepEqual(await run.provider.infer(request, signal()), { intent: "policy-fact", tool: "policy", argument: "tierName" });
        assert.equal(run.stopReason(), undefined);
        assert.equal(events[0]?.outcome, "completed");
        assert.ok(events[0]?.usage);
      } else {
        await assert.rejects(run.provider.infer(request, signal()), /USAGE/u);
        assert.equal(events[0]?.outcome, "failed");
        assert.equal(events[0]?.usage, undefined);
        assert.ok(run.stopReason());
        await assert.rejects(run.provider.infer(request, signal()), /PAID_RUN_UNAVAILABLE|OPENAI_BUDGET_EXHAUSTED/u);
      }
      run.finish(true);
      const rows = readFileSync(setup.ledger, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
      assert.equal(rows.filter((row) => row.event === "reserve").length, 1);
      assert.ok(rows.find((row) => row.event === "reserve").nanos > 0);
      assert.equal(rows.at(-1).passed, kind === "valid");
      assert.equal(setup.calls(), 1);
    }
  }
});

test("commercial identity checks reject unconfirmed Anthropic workspaces and model aliases for both providers", async (t) => {
  const scenarios = [
    ["anthropic", "missing-workspace"], ["anthropic", "wrong-workspace"],
    ["anthropic", "alias"], ["openai", "alias"]
  ] as const;
  for (const [vendor, mismatch] of scenarios) {
    const setup = pilot(t);
    const options = vendor === "openai" ? setup.approve("identity") : setup.approveAnthropic("identity");
    const run = openPaidEvaluation({ ...options, async fetcher(url, init) {
      const response = await options.fetcher(url, init);
      const body = await response.json() as Record<string, unknown>;
      const headers = new Headers(response.headers);
      if (mismatch === "missing-workspace") headers.delete("anthropic-workspace-id");
      if (mismatch === "wrong-workspace") headers.set("anthropic-workspace-id", "wrkspc_other_fixture");
      if (mismatch === "alias") body.model = String(body.model) + "-alias";
      return Response.json(body, { headers });
    } });
    await assert.rejects(run.provider.infer(request, signal()), mismatch === "alias" ? /MODEL/u : /TRANSPORT/u);
    assert.ok(run.stopReason());
    run.finish(true);
    assert.equal(setup.calls(), 1);
    assert.match(readFileSync(setup.ledger, "utf8").trimEnd().split("\n").at(-1) ?? "", /"passed":false/u);
  }
});

test("composition cannot reserve a commercial call and an aborted request keeps its reservation until settlement", async (t) => {
  const setup = pilot(t);
  const entered = Promise.withResolvers<void>();
  const settle = Promise.withResolvers<void>();
  const events: Parameters<Open["onAttempt"]>[0][] = [];
  const controller = new AbortController();
  const run = openPaidEvaluation({ ...setup.approveAnthropic("settlement"), onAttempt: (event) => events.push(event),
    async fetcher(_url, init) {
      entered.resolve();
      await settle.promise;
      init?.signal?.throwIfAborted();
      return assert.fail("Expected cancelled transport");
    }
  });
  await assert.rejects(run.provider.infer({ ...request, stage: "compose" }, signal()), /WORKLOAD_NOT_APPROVED/u);
  assert.doesNotMatch(readFileSync(setup.ledger, "utf8"), /"event":"reserve"/u);
  const rejected = assert.rejects(run.provider.infer(request, controller.signal), /ABORTED/u);
  await entered.promise;
  try {
    controller.abort();
    assert.throws(() => run.finish(false), /PAID_RUN_UNAVAILABLE/u);
    await assert.rejects(run.provider.infer(request, signal()), /PAID_RUN_UNAVAILABLE/u);
    assert.equal(events.length, 0);
  } finally { settle.resolve(); }
  await rejected;
  assert.equal(events[0]?.outcome, "aborted");
  run.finish(true);
  const ledger = readFileSync(setup.ledger, "utf8");
  assert.equal(ledger.match(/"event":"reserve"/gu)?.length, 1);
  assert.match(ledger.trimEnd().split("\n").at(-1) ?? "", /"passed":false/u);
});

test("holdout requires a passed smoke on the same project, model, benchmark and pricing", async (t) => {
  const setup = pilot(t, { candidateAttempts: 2, smokeAttempts: 1 });
  const holdout = sha256("sealed corpus");
  const sealedRun = () => ({ ...setup.approve("holdout", { phase: "holdout", corpusSha256: holdout }),
    phase: "holdout" as const, corpusSha256: holdout });
  assert.throws(() => openPaidEvaluation(sealedRun()), /PASSED_SMOKE_REQUIRED/u);
  const first = openPaidEvaluation(setup.approve("smoke"));
  await first.provider.infer(request, signal());
  first.finish(true);
  const full = openPaidEvaluation(sealedRun());
  await full.provider.infer(request, signal());
  await assert.rejects(full.provider.infer(request, signal()), /PAID_BUDGET_EXHAUSTED/u);
  full.finish(false);
  assert.equal(setup.calls(), 2);
});

test("pilot budget limits combined spend across model candidates", async (t) => {
  const setup = pilot(t, { totalUsd: 0.003, candidateUsd: 0.003, smokeUsd: 0.003 });
  const first = openPaidEvaluation(setup.approve("candidate-a"));
  await first.provider.infer(request, signal());
  first.finish(true);
  const second = openPaidEvaluation(setup.approveAnthropic("candidate-b"));
  await assert.rejects(second.provider.infer(request, signal()), /PAID_BUDGET_EXHAUSTED/u);
  second.finish(false);
  assert.equal(setup.calls(), 1);
});

test("Anthropic rejects wrong approval, scope and workload before dispatch and keeps smoke reservations across runs", async (t) => {
  const setup = pilot(t, { smokeAttempts: 1 });
  const options = setup.approveAnthropic("haiku");
  assert.throws(() => openPaidEvaluation({ ...options, env: { ...options.env, CARE_PLUS_APPROVAL_SHA256: undefined } }), /RUN_NOT_APPROVED/u);
  assert.throws(() => openPaidEvaluation({ ...options, env: { ...options.env, ANTHROPIC_WORKSPACE_ID: "wrkspc_other" } }), /INVALID_RUN_APPROVAL/u);
  assert.throws(() => openPaidEvaluation({ ...options, workload: "document" }), /INVALID_RUN_APPROVAL/u);
  const run = openPaidEvaluation(options);
  await assert.rejects(run.provider.infer({ ...request, stage: "clinical" }, signal()), /WORKLOAD_NOT_APPROVED/u);
  assert.equal(setup.calls(), 0);
  await run.provider.infer(request, signal());
  run.finish(true);
  const second = openPaidEvaluation(setup.approveAnthropic("second-haiku"));
  await assert.rejects(second.provider.infer(request, signal()), /PAID_BUDGET_EXHAUSTED/u);
  second.finish(false);
  assert.equal(setup.calls(), 1);
});

test("an active run holds the ledger and only one attempt may be in flight", async (t) => {
  const setup = pilot(t);
  let release: () => void = () => {};
  let dispatched = 0;
  const options = setup.approve("first");
  const first = openPaidEvaluation({ ...options, fetcher: async () => {
    dispatched++;
    await new Promise<void>((resolve) => { release = resolve; });
    return providerResponse("gpt-6-luna");
  } });
  const pending = first.provider.infer(request, signal());
  assert.equal(dispatched, 1);
  assert.throws(() => openPaidEvaluation(setup.approve("second")), { code: "EEXIST" });
  await assert.rejects(first.provider.infer(request, signal()), /PAID_RUN_UNAVAILABLE/u);
  release();
  await pending;
  first.finish(false);
  assert.equal(dispatched, 1);
});

test("a failed transport is attempted once and blocks further sends", async (t) => {
  const setup = pilot(t);
  let calls = 0;
  const run = openPaidEvaluation({ ...setup.approve("failed"), async fetcher() { calls++; throw new Error("fake timeout"); } });
  await assert.rejects(run.provider.infer(request, signal()), /OPENAI_TRANSPORT_ERROR/u);
  await assert.rejects(run.provider.infer(request, signal()), /PAID_RUN_UNAVAILABLE/u);
  assert.equal(calls, 1);
  run.finish(false);
});

test("an interrupted dispatch leaves its preflight reservation and fails closed after process exit", (t) => {
  const setup = pilot(t);
  const options = setup.approve("crashed");
  const code = [
    'import {openPaidEvaluation} from "./scripts/care-plus-paid-control.ts";',
    'import {interpretRequest} from "./scripts/care-plus-benchmark-schema.ts";',
    'const [directory, approvalPath, corpusSha256, benchmarkSha256] = process.argv.slice(1);',
    'const run = openPaidEvaluation({allowPaid: true, provider: "openai", workload: "conversation", phase: "smoke", directory, approvalPath, corpusSha256, benchmarkSha256,',
    'now: () => Date.parse("2026-12-07T08:00:00Z"), env: { ...process.env, CI: undefined }, onAttempt(){},',
    'fetcher: async () => process.exit(19)});',
    'await run.provider.infer(interpretRequest("What is my policy tier?"), new AbortController().signal);'
  ].join("\n");
  const child = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", code,
    options.directory, options.approvalPath, corpus, benchmark], { env: { ...process.env, ...options.env }, encoding: "utf8" });
  assert.equal(child.status, 19, child.stderr);
  assert.match(readFileSync(setup.ledger, "utf8"), /"event":"reserve"/u);
  const after = setup.approve("after");
  assert.throws(() => openPaidEvaluation(after), { code: "EEXIST" });
  unlinkSync(join(setup.directory, "ledger.lock"));
  assert.throws(() => openPaidEvaluation(after), /PREVIOUS_RUN_INCOMPLETE/u);
  assert.equal(setup.calls(), 0);
});

test("missing/torn ledgers fail closed, and initialization cannot overwrite reservations", (t) => {
  const setup = pilot(t);
  assert.throws(() => initializePilot(setup.directory, setup.pilotSha), { code: "EEXIST" });
  const options = setup.approve("rejected");
  appendFileSync(setup.ledger, '{"event":"reserve"');
  assert.throws(() => openPaidEvaluation(options), /INVALID_LEDGER/u);
  unlinkSync(setup.ledger);
  assert.throws(() => openPaidEvaluation(options), { code: "ENOENT" });
  assert.equal(setup.calls(), 0);
});

for (const vendor of ["openai", "anthropic"] as const) {
  test(`the approved ${vendor} CLI completes four smoke turns over its mocked direct wire`, (t) => {
    const setup = pilot(t);
    const disclosed = readConversationCorpus();
    const corpusSha256 = sha256(JSON.stringify([disclosed.corpusSha256, disclosed.corpus.scenarios.filter(s => s.smoke).map(s => s.id)]));
    const approve = vendor === "openai" ? setup.approve : setup.approveAnthropic;
    const options = approve("cli-smoke", { corpusSha256, benchmarkSha256: benchmarkSha256(),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString().replace(/\.\d{3}Z$/u, "Z"),
      pricing: { asOf: new Date().toISOString().slice(0, 10), source: vendor === "openai" ? "https://openai.com/api/pricing/" :
        "https://platform.claude.com/docs/en/models/haiku-5-5/overview",
        nanosPerToken: { input: 500, cached: 100, write30m: 1000, write12h: 1000, output: 1000 } } });
    const preload = `
      const replies = [
        { intent: "policy-fact", tool: "policy", argument: "individualRemainingAmount" },
        { intent: "policy-fact", tool: "policy", argument: "individualAnnualLimit" },
        { intent: "coverage", tool: "service", argument: "الرنين" },
        { intent: "select-service", tool: "service", argument: "MRI-BRAIN" }
      ];
      const anthropic = ${JSON.stringify(vendor === "anthropic")};
      globalThis.fetch = async (url, init) => {
        const headers = new Headers(init.headers);
        if (!replies.length || (anthropic
          ? url !== "https://api.anthropic.com/v1/messages" || headers.get("anthropic-workspace-id") !== "wrkspc_fixture"
          : url !== "https://api.openai.com/v1/responses" || headers.get("OpenAI-Project") !== "proj_test_fixture")) process.exit(88);
        const text = JSON.stringify(replies.shift());
        if (anthropic) return Response.json({ type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn",
          usage: { input_tokens: 30, output_tokens: 12, service_tier: "standard" },
          content: [{ type: "text", text }] }, { headers: { "anthropic-workspace-id": "wrkspc_fixture" } });
        return Response.json({ model: "gpt-6-luna", service_tier: "default", status: "completed",
          usage: { input_tokens: 30, input_tokens_details: { cached_tokens: 0 },
            output_tokens: 12, output_tokens_details: { reasoning_tokens: 0 } },
          output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text }] }] });
      };
    `;
    const arguments_ = ["--experimental-strip-types", "scripts/evaluate-direct-models.ts", "--allow-paid", vendor,
      "conversation", "--smoke", options.directory, options.approvalPath];
    const env = { ...process.env, ...options.env, CI: "", CARE_PLUS_DIAGNOSTIC_EVIDENCE_SHA256: undefined };
    const before = readFileSync(setup.ledger);
    const rawPath = join(options.directory, "must-not-exist.jsonl");
    const trap = "data:text/javascript," + encodeURIComponent("globalThis.fetch=async()=>process.exit(88)");
    const refused = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "--import", trap,
      ...arguments_, "--diagnostic-evidence", rawPath], {
      env: { ...env, CARE_PLUS_DIAGNOSTIC_EVIDENCE_SHA256: sha256(rawPath) }, encoding: "utf8",
    });
    assert.equal(refused.status, 3, refused.stderr);
    assert.equal(refused.stderr.trim(), "DIAGNOSTIC_EVIDENCE_DISABLED");
    assert.equal(refused.stdout, "");
    assert.equal(existsSync(rawPath), false);
    assert.equal(existsSync(join(options.directory, "ledger.lock")), false);
    assert.deepEqual(readFileSync(setup.ledger), before);

    const run = spawnSync(process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(preload), ...arguments_],
      { env, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    const summary = JSON.parse(run.stdout.trim().split("\n").at(-1)!);
    assert.equal(summary.appPasses, 4);
    assert.equal(summary.inference.intentExact, 4);
    assert.deepEqual(summary.usage.input, { total: 120, observed: 4, missing: 0 });
    assert.deepEqual(summary.usage.output, { total: 48, observed: 4, missing: 0 });
    assert.equal(summary.usage.estimatedUsd.observed, 4);
    assert.equal(summary.usage.reservedUsd.observed, 4);
    assert.ok(summary.usage.reservedUsd.total >= summary.usage.estimatedUsd.total);
    assert.doesNotMatch(run.stdout, /"(?:diagnosticEvidence|proposal-evidence|argumentCodePoints)"/u);
    const ledger = readFileSync(setup.ledger, "utf8");
    assert.equal((ledger.match(/"event":"reserve"/gu) ?? []).length, 4);
    assert.match(ledger, /"passed":true/u);
  });
}
