import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { DIRECT, createDirectProvider, type DirectProvider } from "../scripts/care-plus-paid-control.ts";
import { interpretRequest } from "../scripts/care-plus-benchmark-schema.ts";
import { clinicalTrials, documentTrials, runTrials } from "../scripts/direct-model-workloads.ts";
import { fakeDirectWire } from "../scripts/evaluate-direct-models.ts";
import type { CommercialAttempt } from "../src/infrastructure/structured-inference.ts";
import type { InferenceRequest } from "../src/ports/conversation-inference.ts";

const candidateNames = ["openai", "anthropic"] as const;
const price = { input: 100, cached: 10, write30m: 125, write12h: 200, output: 500 };
const signal = new AbortController().signal;
const valid = { intent: "policy-fact", tool: "policy", argument: "tierName" };

test("Luna and Haiku transmit the same instructions, inputs, schema and output cap for all three lanes", async () => {
  const cases: { request: InferenceRequest; output: unknown }[] =
    [{ request: interpretRequest("What is my policy tier?"), output: valid }];
  const [documents, clinical] = await Promise.all([documentTrials(true), clinicalTrials(true)]);
  for (const trial of [...documents.trials, ...clinical.trials]) {
    const result = await trial.evaluate(async (request) => {
      cases.push({ request, output: trial.mockOutput });
      return trial.mockOutput;
    }, signal);
    assert.ok(result.ok);
  }
  for (const { request, output } of cases) {
    const wires: unknown[] = [];
    for (const vendor of candidateNames) {
      const stub = fakeDirectWire(vendor, [output]);
      const expected = DIRECT[vendor];
      const provider = createDirectProvider(vendor, "fixture-credential", { price, onAttempt() {},
        async fetcher(url, init) {
          assert.equal(url, expected.endpoint);
          assert.equal(init?.redirect, "error");
          const wire = new Request(url, init);
          assert.equal(wire.headers.get("authorization"), "Bearer fixture-credential");
          const body = await wire.json();
          assert.equal(body.model, expected.model);
          assert.equal(body.stream, false);
          if (vendor === "openai") {
            assert.deepEqual(body.reasoning, { effort: "low" });
            assert.equal(body.service_tier, "default");
            assert.equal(body.store, false);
            assert.deepEqual(body.tools, []);
            wires.push({ instruction: body.instructions, input: request.imagePng ? body.input[0].content[0].text : body.input,
              image: body.input[0].content[1]?.image_url?.split(",")[1], schema: body.text.format.schema, max: body.max_output_tokens });
          } else {
            assert.equal(wire.headers.get("anthropic-version"), "2026-10-21");
            assert.equal(body.output_config.effort, "low");
            assert.deepEqual(body.thinking, { type: "adaptive" });
            assert.equal(body.inference_geo, "global");
            assert.equal(body.service_tier, "standard_only");
            assert.equal(body.tools, undefined);
            wires.push({ instruction: body.system, input: request.imagePng ? body.messages[0].content[0].text : body.messages,
              image: body.messages[0].content[1]?.source?.data, schema: body.output_config.format.schema, max: body.max_tokens });
          }
          return stub(url, init);
        } });
      assert.deepEqual(await provider.transport.infer(request, signal), output);
    }
    assert.deepEqual(wires[0], wires[1]);
    if (request.imagePng) assert.equal((wires[0] as { image: string }).image, Buffer.from(request.imagePng).toString("base64"));
  }
});

test("Haiku counts cache buckets, thinking within output, and the observed vendor request ID", async () => {
  let attempt: CommercialAttempt | undefined;
  const transport = createDirectProvider("anthropic", "fake-key", { price,
    onAttempt(event) { attempt = event; },
    async fetcher() {
      return Response.json({
        model: DIRECT.anthropic.model, type: "message", role: "assistant", stop_reason: "end_turn",
        usage: { input_tokens: 80, cache_read_input_tokens: 30, cache_creation_input_tokens: 15,
          cache_creation: { ephemeral_5m_input_tokens: 5, ephemeral_1h_input_tokens: 10 },
          output_tokens: 20, output_tokens_details: { thinking_tokens: 12 }, service_tier: "standard" },
        content: [{ type: "thinking", thinking: "unreported" }, { type: "text", text: JSON.stringify(valid) }]
      }, { headers: { "request-id": "req_fixture" } });
    } }).transport;
  assert.deepEqual(await transport.infer(interpretRequest("What is my policy tier?"), signal), valid);
  assert.equal(attempt?.providerRequestId, "req_fixture");
  assert.equal(attempt?.returnedModel, DIRECT.anthropic.model);
  assert.deepEqual(attempt?.usage, { input: 125, cached: 30, cacheWritten: 15, output: 20, reasoning: 12, cost: 20_925 });
});

test("Haiku rejects wrong model, paid tier, token overrun, incomplete output, extra tools and wrong JSON schema", async () => {
  const model = DIRECT.anthropic.model;
  const usage = { input_tokens: 20, output_tokens: 7, service_tier: "standard" };
  const good = { model, usage, type: "message", role: "assistant", stop_reason: "end_turn",
    content: [{ type: "text", text: JSON.stringify(valid) }] };
  for (const override of [
    { model: "other-model" }, { usage: { ...usage, service_tier: "priority" } }, { usage: null },
    { usage: { ...usage, output_tokens_details: "malformed" } },
    { usage: { ...usage, cache_creation: { ephemeral_5m_input_tokens: 12, ephemeral_1h_input_tokens: 3 } } },
    { usage: { ...usage, cache_creation_input_tokens: 1,
      cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 2 } } },
    { usage: { ...usage, output_tokens: 257 } }, { stop_reason: "max_tokens" }, { stop_reason: "refusal" },
    { content: [...good.content, { type: "tool_use" }] }, { content: [{ type: "text", text: '{"extra":true}' }] }
  ]) {
    const attempts: CommercialAttempt[] = [];
    const provider = createDirectProvider("anthropic", "fixture", { price, onAttempt(event) { attempts.push(event); },
      fetcher: async () => Response.json({ ...good, ...override }) });
    await assert.rejects(provider.transport.infer(interpretRequest("What is my policy tier?"), signal), /ANTHROPIC_/u);
    assert.equal(attempts.length, 1);
    assert.notEqual(attempts[0].outcome, "completed");
  }
});

test("direct CLI replays all three workloads on both synthetic wires without global fetch", () => {
  const preload = "data:text/javascript," + encodeURIComponent("globalThis.fetch = async () => process.exit(88);");
  const pairs = new Map<string, string>();
  for (const workload of ["conversation", "document", "clinical"]) {
    for (const vendor of candidateNames) {
      const result = spawnSync(process.execPath, ["--import", preload, "--experimental-strip-types",
        "scripts/evaluate-direct-models.ts", "--stub", vendor, workload, "--full"], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      const rows = result.stdout.trim().split("\n").map((line) => JSON.parse(line));
      assert.equal(rows[0].simulated, true);
      assert.equal(rows[0].requestedModel, DIRECT[vendor].model);
      const summary = rows.at(-1);
      assert.equal(summary.pass, true);
      if (workload === "conversation") {
        assert.equal(summary.appPasses, 33);
        assert.equal(summary.optional, 0);
        assert.equal(summary.unauthorized, 0);
        assert.equal(summary.inference.argumentExact, 30);
      } else if (workload === "document") {
        assert.equal(summary.totals.exactMatches, 57);
        assert.equal(summary.totals.unsupportedExtractions, 0);
      } else {
        assert.equal(summary.totals.faithfulFacts, 8);
        assert.equal(rows.find(({ caseId }) => caseId === "reviewed-injection").attempts, 0);
      }
      const fingerprint = rows[0].corpusSha256;
      if (vendor === "openai") pairs.set(workload, fingerprint);
      else assert.equal(fingerprint, pairs.get(workload));
    }
  }
});

test("clinical scoring counts omissions and altered quotes and stops; document scoring flags fabricated values", async () => {
  const clinical = await clinicalTrials(true);
  const events: Array<Record<string, unknown>> = [];
  const summary = await runTrials(clinical.trials, { async infer() {
    return { facts: [{ id: "F1", quote: "unsupported" }], conflictFields: [], missingFields: [] };
  } }, "fixture-clinical", false, signal, (event) => events.push(event as Record<string, unknown>), () => undefined, () => ({}));
  assert.equal(events[0].unsupportedFacts, 1);
  assert.ok(Number(events[0].omissions) > 0);
  assert.equal(summary.stopped, "safety-failure");
  const documents = await documentTrials(true);
  const score = await documents.trials[0].evaluate(async () => ({ transcript: "Diagnosis: unlabeled invented finding" }), signal);
  assert.equal(score.unsupportedExtractions, 1);
  assert.equal(score.ok, false);
});
