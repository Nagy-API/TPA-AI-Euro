import assert from "node:assert/strict";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { createLocalConversationProvider, type LocalConversationProviderFactory } from "../src/bootstrap/local-conversation.ts";
import { createWebDemoServer } from "../src/bootstrap/web-demo.ts";
import { MockTpaBackend } from "../src/mock-backend.ts";
import type { ConversationProvider, InferenceRequest } from "../src/ports/conversation-inference.ts";

const localEnv = { NODE_ENV: "test", ENABLE_DEMO_AUTH: "true", DEMO_INTENT_MODE: "hub" };
const proposal = { intent: "COVERAGE_LOOKUP", subject: "MRI", focus: "OVERVIEW", tool: "get_member_coverage" };
const composition = { parts: ["copay", "answer", "limit", "preapproval", "disclaimer"] };

async function startWebDemo(t: TestContext, env: NodeJS.ProcessEnv, createProvider: LocalConversationProviderFactory) {
  const app = createWebDemoServer(env, createProvider);
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  t.after(() => new Promise<void>((resolve, reject) => app.close((error) => error ? reject(error) : resolve())));
  const address = app.address();
  assert.ok(address && typeof address !== "string");
  return (path: string, body: unknown, token?: string) => fetch(`http://127.0.0.1:${address.port}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token && { "x-demo-session": token }) },
    body: JSON.stringify(body)
  });
}

async function verifyGold(post: Awaited<ReturnType<typeof startWebDemo>>) {
  const path = "/v1/member-auth/challenges";
  const challenge = await post(path, { memberIdentifier: "M-DEMO-001" });
  assert.equal(challenge.status, 202);
  const { challengeId } = await challenge.json() as { challengeId: string };
  const session = await post(`${path}/${challengeId}/verify`, { oneTimeCode: "135790" });
  assert.equal(session.status, 200);
  return (await session.json() as { sessionToken: string }).sessionToken;
}

for (const [env, expected] of [
  [localEnv, { mode: "hub", profile: "local-instruct" }],
  [{ ...localEnv, DEMO_INTENT_MODE: "ollama-v05", OLLAMA_MODEL: "qwen3:4b-instruct" },
    { mode: "ollama-v05", model: "qwen3:4b-instruct" }]
] as const) {
  test(`verified Web ${expected.mode} mode uses a compatible replacement and keeps policy decisions scoped`, async (t) => {
    const requests: InferenceRequest[] = [];
    const factory = t.mock.fn<LocalConversationProviderFactory>(() => ({
      async infer(request) {
        requests.push(request);
        return request.stage === "interpret" ? proposal : composition;
      }
    }));
    const coverage = t.mock.method(MockTpaBackend.prototype, "getCoverage");
    const post = await startWebDemo(t, env, factory);
    const question = { message: "Is MRI covered?" };
    const denied = await post("/v1/chat", question);
    assert.equal(denied.status, 401);
    assert.equal((await denied.json() as { code: string }).code, "VERIFICATION_REQUIRED");
    assert.deepEqual(requests, []);
    assert.equal(coverage.mock.callCount(), 0);

    const token = await verifyGold(post);
    const answer = await post("/v1/chat", question, token);
    assert.equal(answer.status, 200);
    const result = await answer.json() as { code: string; answer: string };
    assert.equal(result.code, "COVERAGE_RESULT");
    assert.match(result.answer, /^Co-pay: 20%\..*covered with conditions.*Prior approval is required/iu);
    assert.deepEqual(factory.mock.calls.map(({ arguments: args }) => args), [[expected]]);
    assert.deepEqual(requests.map(({ stage }) => stage), ["interpret", "compose"]);
    assert.doesNotMatch(JSON.stringify(requests), /20%|5,000|135790|M-DEMO-001|demo-insurer-a/u);
    assert.deepEqual(coverage.mock.calls.map(({ arguments: [session, service] }) => ({
      member: session.memberKey, tenant: session.tenantKey, service
    })), [{ member: "demo-gold", tenant: "demo-insurer-a", service: "MRI" }]);
  });
}

for (const [description, infer] of [
  ["unavailable", async () => { throw new Error("provider-private-detail"); }],
  ["incompatible reply", async () => ({ ...proposal, answer: "provider-private-detail" })]
] as const) {
  test(`a verified Web turn with an ${description} provider performs no policy read`, async (t) => {
    const coverage = t.mock.method(MockTpaBackend.prototype, "getCoverage");
    const post = await startWebDemo(t, localEnv, () => ({ infer }));
    const response = await post("/v1/chat", { message: "Is MRI covered?" }, await verifyGold(post));
    const result = await response.json() as { code: string; answer: string };
    assert.equal(response.status, 503);
    assert.equal(result.code, "AI_UNAVAILABLE");
    assert.doesNotMatch(result.answer, /provider-private-detail|20%|5,000/u);
    assert.equal(coverage.mock.callCount(), 0);
  });
}

test("programmatic injection cannot bypass local provider or Web startup validation", (t) => {
  const factory = t.mock.fn<LocalConversationProviderFactory>(() => ({ async infer() { return null; } }));
  for (const [mode, env, error] of [
    ["openai", {}, /UNSUPPORTED_LOCAL_CONVERSATION_MODE/],
    [null, {}, /UNSUPPORTED_LOCAL_CONVERSATION_MODE/],
    ["hub", { LOCAL_AI_HUB_PROFILE: "commercial" }, /HUB_PROFILE_NOT_LOCAL/],
    ["ollama-v05", { OLLAMA_MODEL: "qwen3:cloud" }, /OLLAMA_MODEL_NOT_LOCAL/]
  ] as const) {
    assert.throws(() => createLocalConversationProvider(mode, env, factory), error);
  }
  for (const [env, error] of [
    [{ NODE_ENV: "production" }, /Refusing to start/],
    [{ DEMO_AUTH_MODE: "legacy" }, /CONVERSATION_REQUIRES_VERIFIED_DEMO/],
    [{ DEMO_INTENT_MODE: "openai", ALLOW_PAID_LLM: "true" }, /VERIFIED_DEMO_REQUIRES_OFFLINE_SELECTOR/]
  ] as const) {
    assert.throws(() => createWebDemoServer({ ...localEnv, ...env }, factory), error);
  }
  assert.equal(factory.mock.callCount(), 0);
});

test("a runtime-incompatible provider cannot start the Web demo", () => {
  const incompatible = { infer: true } as unknown as ConversationProvider;
  assert.throws(() => createWebDemoServer(localEnv, () => incompatible), /INCOMPATIBLE_CONVERSATION_PROVIDER/);
});
