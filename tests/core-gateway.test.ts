import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { createWebDemoServer } from "../src/bootstrap/web-demo.ts";
import { CoreGatewayAdapter } from "../src/infrastructure/core-gateway.ts";
import { CoreStaffLogin } from "../src/infrastructure/core-staff-login.ts";
import { SyntheticCoreMemberAuth } from "../src/infrastructure/synthetic-core-member-auth.ts";

const localToken = "a".repeat(43);
const memberToken = "AIS-synthetic-gold";
const verifiedCardNumber = "synthetic-card-a";
const tenantCode = "synthetic-tenant";
const aisExpires = new Date(Date.now() + 240_000).toISOString();
const ais = { memberToken, tenantCode, expiresAtUtc: aisExpires };
const serviceAuth = { accessToken: async () => jwt, invalidate: () => {} };
const jwt = "synthetic.member.jwt";
const coreOrigin = "http://127.0.0.1";
const context = {
  memberToken, tenantCode, sessionExpiresAtUtc: aisExpires,
  policyNumber: "synthetic-policy-key",
  individualRemainingAmount: 35500,
  policyExclusions: { unreviewed: "private fixture" }
};
const coverage = {
  isEligible: true,
  isCovered: true,
  requiresPreApproval: true,
  isReadOnlySimulation: true, benefitCategory: "Radiology", estimatedCost: 1500,
  copayPercent: 10,
  memberCopayAmount: 150,
  insurerShareAmount: 1350,
  individualRemainingBefore: 35500,
  subLimitRemainingBefore: null,
  companyAggregatePoolRemainingBefore: 48000,
  preExistingPoolRemainingBefore: 7000,
  automatedSummary: "unreviewed fixture"
};
const estimate = { benefitCategory: "Radiology", estimatedCost: 1500 } as const;

function gatewayTransport(read: typeof fetch, issue = ais, observe?: (path: string) => void): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    observe?.(path);
    assert.equal(request.redirect, "error");
    assert.equal(request.headers.get("authorization"), "Bearer " + jwt);
    if (path === "/api/AiGateway/session") {
      assert.deepEqual(await request.json(), { verifiedCardNumber, ttlMinutes: 5 });
      return Response.json(issue);
    }
    if (path === "/api/AiGateway/session/revoke") {
      assert.deepEqual(await request.json(), { memberToken });
      return Response.json({ memberToken, isRevoked: true, revokedAtUtc: new Date().toISOString() });
    }
    return read(input, init);
  };
}

function fixture(transport: typeof fetch, timeoutMs = 1000, issue = ais) {
  let now = Date.now();
  const auth = new SyntheticCoreMemberAuth({
    localToken, verifiedCardNumber, tenantCode, memberKey: "synthetic-gold", tenantKey: "synthetic-tenant",
    expiresAt: now + 10_000
  }, () => now);
  const adapter = new CoreGatewayAdapter({ origin: coreOrigin, auth, serviceAuth, transport: gatewayTransport(transport, issue), timeoutMs });
  return { auth, adapter, expire: () => { now += 10_000; } };
}

test("Core context and category estimate use the bound grant and disclose only approved facts", async () => {
  const requests: Request[] = [];
  const { adapter } = fixture(async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    return Response.json(request.method === "GET" ? context : coverage);
  });
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  assert.deepEqual(await adapter.getMemberContext(session), { individualRemainingAmount: 35500 });
  assert.deepEqual(await adapter.estimateCategoryCoverage(session, estimate), {
    benefitCategory: "Radiology", estimatedCost: 1500,
    isEligible: true, isCovered: true, requiresPreApproval: true,
    copayPercent: 10, memberCopayAmount: 150, insurerShareAmount: 1350,
    individualRemainingBefore: 35500, subLimitRemainingBefore: null
  });
  assert.deepEqual(requests.map(({ method, url, redirect }) => [method, new URL(url).pathname, redirect]), [
    ["GET", "/api/AiGateway/" + memberToken + "/context", "error"],
    ["POST", "/api/AiGateway/" + memberToken + "/check-coverage", "error"]
  ]);
  assert.ok(requests.every((request) => request.headers.get("authorization") === "Bearer " + jwt));
  assert.deepEqual(await requests[1].json(), { ...estimate, providerCode: null });
  await assert.rejects(adapter.getCoverage(session, "MRI"), { code: "UNSUPPORTED_SERVICE" });
  assert.equal(requests.length, 2);
});

test("a missing, invalid, expired or forged member or tenant session cannot dispatch", async () => {
  let requests = 0;
  const { adapter, expire } = fixture(async () => {
    requests++;
    return Response.json(coverage);
  });
  assert.equal(await adapter.resolveSession(""), null);
  assert.equal(await adapter.resolveSession("invalid"), null);
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  for (const forged of [{ ...session, memberKey: "synthetic-silver" }, { ...session, tenantKey: "another-tenant" }]) {
    await assert.rejects(adapter.estimateCategoryCoverage(forged, estimate), { code: "VERIFICATION_REQUIRED" });
  }
  expire();
  assert.equal(await adapter.resolveSession(localToken), null);
  await assert.rejects(adapter.getMemberContext(session), { code: "VERIFICATION_REQUIRED" });
  assert.equal(requests, 0);
});

test("Core discards an otherwise successful response after local revocation", async () => {
  let revoke: () => void;
  const { auth, adapter } = fixture(async () => {
    revoke();
    return Response.json(coverage);
  });
  revoke = () => auth.revokeSession(localToken);
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  await assert.rejects(adapter.estimateCategoryCoverage(session, estimate), { code: "VERIFICATION_REQUIRED" });
  assert.equal(await adapter.resolveSession(localToken), null);
});

test("Core fails closed on an expired session during the read", async () => {
  let expireDuringRead: () => void;
  const { adapter, expire } = fixture(async () => {
    expireDuringRead();
    return Response.json(context);
  });
  expireDuringRead = expire;
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  await assert.rejects(adapter.getMemberContext(session), { code: "VERIFICATION_REQUIRED" });
});

test("the bound grant rejects another authenticated synthetic account", async () => {
  let requests = 0;
  const { adapter } = fixture(async () => { requests++; return Response.json(context); });
  for (const tenantKey of ["synthetic-tenant", "synthetic-tenant-b"]) {
    const otherAuth = new SyntheticCoreMemberAuth({
      localToken: "b".repeat(43), verifiedCardNumber: "other-card", tenantCode,
      memberKey: "synthetic-silver", tenantKey, expiresAt: Date.now() + 60_000
    });
    const foreignSession = otherAuth.resolveSession("b".repeat(43));
    assert.ok(foreignSession);
    await assert.rejects(adapter.getMemberContext(foreignSession), { code: "VERIFICATION_REQUIRED" });
  }
  assert.equal(requests, 0);
});

test("Core rejects malformed context and coverage without leaking upstream content", async () => {
  const badContexts = [{ ...context, memberToken: "another-member" }, { ...context, individualRemainingAmount: "35500" }, {}];
  const badEstimates = [{ ...coverage, isCovered: "true" }, { ...coverage, copayPercent: 110 },
    { ...coverage, subLimitRemainingBefore: undefined }, { ...coverage, insurerShareAmount: -12 },
    { ...coverage, isReadOnlySimulation: false }, { ...coverage, estimatedCost: 1400 }, null];
  for (const malformed of [...badContexts, ...badEstimates]) {
    const { adapter } = fixture(async () => Response.json(malformed));
    const session = await adapter.resolveSession(localToken);
    assert.ok(session);
    const read = badContexts.some((candidate) => candidate === malformed)
      ? adapter.getMemberContext(session) : adapter.estimateCategoryCoverage(session, estimate);
    await assert.rejects(read, { code: "INVALID_CORE_RESPONSE", message: "INVALID_CORE_RESPONSE" });
  }
});

test("Core maps authentication, transport and deadline failures to fixed codes", async () => {
  for (const status of [401, 403, 500, 302]) {
    const { adapter } = fixture(async () => new Response("private upstream details", { status }));
    const session = await adapter.resolveSession(localToken);
    assert.ok(session);
    await assert.rejects(adapter.getMemberContext(session), {
      code: status === 401 || status === 403 ? "VERIFICATION_REQUIRED" : "CORE_UNAVAILABLE"
    });
  }
  const { adapter } = fixture(async () => new Promise<Response>(() => {}), 20);
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    await assert.rejects(adapter.getMemberContext(session), { code: "CORE_TIMEOUT" });
    const controller = new AbortController();
    const pending = adapter.getMemberContext(session, controller.signal);
    controller.abort(new Error("private abort reason"));
    await assert.rejects(pending, { code: "CORE_CANCELLED", message: "CORE_CANCELLED" });
  } finally {
    clearTimeout(keepAlive);
  }
});

test("the Core deadline also covers consumption of the response body", async () => {
  const { adapter } = fixture(async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode("{")); }
  }), { headers: { "content-type": "application/json" } }), 20);
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    await assert.rejects(adapter.getMemberContext(session), { code: "CORE_TIMEOUT" });
  } finally {
    clearTimeout(keepAlive);
  }
});

test("Core rejects an overdue response even before the timeout callback runs", async (t) => {
  const now = performance.now.bind(performance);
  let elapsed = 0;
  t.mock.method(performance, "now", () => now() + elapsed);
  const { adapter } = fixture(async () => {
    elapsed = 1500;
    return Response.json(context);
  });
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  await assert.rejects(adapter.getMemberContext(session), { code: "CORE_TIMEOUT" });
});

function env(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "development", TPA_BACKEND: "core", TPA_CORE_SYNTHETIC_DEV: "true",
    TPA_CORE_ORIGIN: coreOrigin, TPA_CORE_LOCAL_SESSION_TOKEN: localToken,
    TPA_CORE_VERIFIED_CARD_NUMBER: verifiedCardNumber, TPA_CORE_TENANT_CODE: tenantCode, TPA_CORE_MEMBER_KEY: "synthetic-gold",
    TPA_CORE_TENANT_KEY: "synthetic-tenant", TPA_CORE_EXPIRES_AT: new Date(Date.now() + 60_000).toISOString()
  };
}

async function web(t: TestContext, transport: typeof fetch, report?: (event: unknown) => void, observe?: (path: string) => void) {
  const server = createWebDemoServer(env(), () => { throw new Error("provider must never run"); },
    { transport: gatewayTransport(transport, ais, observe), serviceAuth, report });
  server.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port;
  const headers = { authorization: "Bearer " + localToken, "content-type": "application/json" };
  return { base, headers };
}

test("the Web entry point serves Core facts deterministically without calling inference", async (t) => {
  const { base, headers } = await web(t, async (input) =>
    Response.json(String(input).endsWith("/context") ? context : coverage));
  const member = await fetch(base + "/v1/member/context", { headers });
  assert.equal(member.status, 200);
  assert.deepEqual(await member.json(), { individualRemainingAmount: 35500 });
  const result = await fetch(base + "/v1/member/coverage-estimate", {
    method: "POST", headers, body: JSON.stringify(estimate)
  });
  assert.equal(result.status, 200);
  const reply = await result.json();
  assert.deepEqual(reply, {
    code: "CATEGORY_COVERAGE_ESTIMATE",
    answer: "Radiology category estimate for the supplied cost of 1,500. Eligible: yes. Covered at category level: yes. Prior approval required: yes. Copay: 10%. Member share: 150. Insurer share: 1,350. Individual balance before estimate: 35,500. Service-specific coverage remains unconfirmed."
  });
  const logout = await fetch(base + "/v1/member-auth/logout", { method: "POST", headers });
  assert.equal(logout.status, 200);
  assert.equal((await fetch(base + "/v1/member/context", { headers })).status, 401);
});

test("Web rejects missing auth, unknown services, missing costs and identity overrides before Core dispatch", async (t) => {
  let requests = 0;
  const { base, headers } = await web(t, async () => { requests++; return Response.json(coverage); });
  const url = base + "/v1/member/coverage-estimate";
  assert.equal((await fetch(base + "/v1/member/context")).status, 401);
  assert.equal((await fetch(base + "/v1/member/context", { headers: { authorization: "Bearer " + memberToken } })).status, 401);
  for (const invalid of [{ benefitCategory: "MRI", estimatedCost: 1500 }, { benefitCategory: "Radiology" },
    { ...estimate, estimatedCost: 0 }, { ...estimate, memberToken }, { ...estimate, tenantKey: "another-tenant" },
    { ...estimate, providerCode: "unverified-provider" }]) {
    assert.equal((await fetch(url, { method: "POST", headers, body: JSON.stringify(invalid) })).status, 400);
  }
  const oversized = await fetch(url, { method: "POST", headers, body: " ".repeat(3000) });
  assert.equal(oversized.status, 400);
  assert.deepEqual(await oversized.json(), { error: "INVALID_ESTIMATE" });
  assert.equal(requests, 0);
});

test("Core errors in Web have no fixture fallback and diagnostics are redacted", async (t) => {
  const events: unknown[] = [];
  const { base, headers } = await web(t, async () => { throw new Error(jwt + memberToken); },
    (event) => events.push(event));
  const response = await fetch(base + "/v1/member/coverage-estimate", {
    method: "POST", headers, body: JSON.stringify(estimate)
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "CORE_UNAVAILABLE" });
  assert.deepEqual(events, [{ operation: "coverage-estimate", code: "CORE_UNAVAILABLE" }]);
  assert.equal((await fetch(base + "/v1/chat", { method: "POST", headers, body: '{"message":"MRI"}' })).status, 503);
});

test("Web cancellation reaches the pending Core transport", { timeout: 3000 }, async (t) => {
  const started = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const { base, headers } = await web(t, async (_, init) => {
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        stopped.resolve();
        reject(init.signal?.reason);
      }, { once: true });
      started.resolve();
    });
  });
  const controller = new AbortController();
  const pending = fetch(base + "/v1/member/context", { headers, signal: controller.signal });
  await started.promise;
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await stopped.promise;
});

test("rendering preserves tiny positive amounts and a zero sublimit", async (t) => {
  const { base, headers } = await web(t, async () => Response.json({ ...coverage, estimatedCost: 1e-22, subLimitRemainingBefore: 0 }));
  const response = await fetch(base + "/v1/member/coverage-estimate", {
    method: "POST", headers, body: JSON.stringify({ ...estimate, estimatedCost: 1e-22 })
  });
  assert.equal(response.status, 200);
  const reply = await response.json();
  assert.match(reply.answer, /supplied cost of 1e-22/);
  assert.match(reply.answer, /Sublimit before estimate: 0\./);
});

test("Core Web mode requires a synthetic development grant and a private origin", () => {
  for (const overrides of [{ NODE_ENV: "production" }, { TPA_CORE_SYNTHETIC_DEV: undefined },
    { TPA_CORE_VERIFIED_CARD_NUMBER: undefined }, { TPA_CORE_ORIGIN: "https://example.com" }, { ENABLE_DEMO_AUTH: "true" },
    { TPA_CORE_EXPIRES_AT: new Date(0).toISOString() }, { TPA_CORE_VERIFIED_CARD_NUMBER: localToken }]) {
    assert.throws(() => createWebDemoServer({ ...env(), ...overrides }, undefined, { serviceAuth }), /CORE_(MODE|CONFIG)_REJECTED/);
  }
});

test("the ordinary Core entry point stays disabled without the verified staff-login contract", () => {
  assert.throws(() => createWebDemoServer(env()), /CORE_AUTH_CONTRACT_REQUIRED/);
});

test("staff login delegates the undocumented wire response and caches only a valid AiOrchestrator credential", async () => {
  const payload = ["opaque test fixture"];
  let logins = 0;
  const login = new CoreStaffLogin(coreOrigin, "synthetic-service-account", "synthetic-password", (value) => {
    assert.deepEqual(value, payload);
    return { token: jwt, role: "AiOrchestrator", expiresAt: Date.now() + 60_000 };
  }, async (input, init) => {
    const request = new Request(input, init);
    assert.equal(new URL(request.url).pathname, "/api/Auth/staff-login");
    assert.equal(request.method, "POST");
    assert.equal(request.redirect, "error");
    assert.equal(request.headers.has("authorization"), false);
    assert.deepEqual(await request.json(), { username: "synthetic-service-account", password: "synthetic-password" });
    logins++;
    return Response.json(payload);
  });
  const { signal } = new AbortController();
  assert.deepEqual(await Promise.all([login.accessToken(signal), login.accessToken(signal)]), [jwt, jwt]);
  assert.equal(await login.accessToken(signal), jwt);
  assert.equal(logins, 1);
  login.invalidate(jwt);
  assert.equal(await login.accessToken(signal), jwt);
  assert.equal(logins, 2);
});

test("staff login rejects administrative, expired and invalid credentials with a redacted error", async () => {
  const valid = { token: jwt, role: "AiOrchestrator", expiresAt: Date.now() + 60_000 };
  const { signal } = new AbortController();
  for (const invalid of [
    { ...valid, role: "TpaAdmin" }, { ...valid, expiresAt: 0 }, { ...valid, token: "private invalid credential" }
  ]) {
    const login = new CoreStaffLogin(coreOrigin, "synthetic-service-account", "synthetic-password",
      () => invalid, async () => Response.json(null));
    await assert.rejects(login.accessToken(signal), { code: "CORE_AUTH_UNAVAILABLE", message: "CORE_AUTH_UNAVAILABLE" });
  }
  const rejected = new CoreStaffLogin(coreOrigin, "synthetic-service-account", "synthetic-password",
    () => assert.fail("no decoder for a denied login"),
    async () => new Response("private upstream credentials", { status: 401 }));
  await assert.rejects(rejected.accessToken(signal), { code: "CORE_AUTH_UNAVAILABLE", message: "CORE_AUTH_UNAVAILABLE" });
});

test("authorization failure in service login blocks AIS issuance", async () => {
  const auth = new SyntheticCoreMemberAuth({
    localToken, verifiedCardNumber, tenantCode, memberKey: "synthetic-a", tenantKey: tenantCode,
    expiresAt: Date.now() + 60_000
  });
  const login = new CoreStaffLogin(coreOrigin, "synthetic-service-account", "synthetic-password",
    () => assert.fail("no decoder for a denied login"), async () => new Response(null, { status: 401 }));
  let attempts = 0;
  const adapter = new CoreGatewayAdapter({
    origin: coreOrigin, auth, serviceAuth: login, transport: async () => {
      attempts++;
      return Response.json(ais);
    }
  });
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  await assert.rejects(adapter.getMemberContext(session), { code: "CORE_AUTH_UNAVAILABLE" });
  assert.equal(attempts, 0);
});

test("logout revokes the AIS token when issuance was already in flight", async () => {
  const auth = new SyntheticCoreMemberAuth({
    localToken, verifiedCardNumber, tenantCode, memberKey: "synthetic-a", tenantKey: tenantCode,
    expiresAt: Date.now() + 60_000
  });
  const issued = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  const calls: string[] = [];
  const adapter = new CoreGatewayAdapter({
    origin: coreOrigin, auth, serviceAuth, transport: async (input, init) => {
      const path = new URL(String(input)).pathname;
      calls.push(path);
      if (path.endsWith("/session")) {
        started.resolve();
        return issued.promise;
      }
      assert.ok(path.endsWith("/session/revoke"));
      assert.deepEqual(JSON.parse(String(init?.body)), { memberToken });
      return Response.json({ memberToken, isRevoked: true, revokedAtUtc: new Date().toISOString() });
    }
  });
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  const read = assert.rejects(adapter.getMemberContext(session), { code: "VERIFICATION_REQUIRED" });
  await started.promise;
  const logout = adapter.revokeSession(localToken);
  assert.equal(await adapter.resolveSession(localToken), null);
  issued.resolve(Response.json(ais));
  await Promise.all([read, logout]);
  assert.deepEqual(calls, ["/api/AiGateway/session", "/api/AiGateway/session/revoke"]);
});

test("failed remote revocation leaves local access closed and can be retried", async () => {
  const auth = new SyntheticCoreMemberAuth({
    localToken, verifiedCardNumber, tenantCode, memberKey: "synthetic-a", tenantKey: tenantCode,
    expiresAt: Date.now() + 60_000
  });
  let revocations = 0;
  const transport: typeof fetch = async (input, init) => {
    if (String(input).endsWith("/session/revoke") && ++revocations === 1) return new Response(null, { status: 503 });
    return gatewayTransport(async () => Response.json(context))(input, init);
  };
  const adapter = new CoreGatewayAdapter({ origin: coreOrigin, auth, serviceAuth, transport });
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  await adapter.getMemberContext(session);
  await assert.rejects(adapter.revokeSession(localToken), { code: "CORE_UNAVAILABLE" });
  assert.equal(await adapter.resolveSession(localToken), null);
  await Promise.all([adapter.revokeSession(localToken), adapter.revokeSession(localToken)]);
  assert.equal(revocations, 2);
});

test("AIS expiry during service authentication prevents dispatch", async (t) => {
  const now = Date.now();
  let elapsed = 0;
  t.mock.method(Date, "now", () => now + elapsed);
  const auth = new SyntheticCoreMemberAuth({
    localToken, verifiedCardNumber, tenantCode, memberKey: "synthetic-a", tenantKey: tenantCode, expiresAt: now + 60_000
  });
  const issued = { ...ais, expiresAtUtc: new Date(now + 2000).toISOString() };
  let credentials = 0;
  let reads = 0;
  const adapter = new CoreGatewayAdapter({
    origin: coreOrigin, auth,
    serviceAuth: {
      accessToken: async () => { if (++credentials === 2) elapsed = 2000; return jwt; },
      invalidate: () => {}
    },
    transport: gatewayTransport(async () => { reads++; return Response.json(context); }, issued)
  });
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  await assert.rejects(adapter.getMemberContext(session), { code: "VERIFICATION_REQUIRED" });
  assert.equal(reads, 0);
});

test("cancellation while waiting for the staff credential prevents abandoned AIS issuance", async () => {
  const auth = new SyntheticCoreMemberAuth({
    localToken, verifiedCardNumber, tenantCode, memberKey: "synthetic-a", tenantKey: tenantCode,
    expiresAt: Date.now() + 60_000
  });
  const credential = Promise.withResolvers<string>();
  const started = Promise.withResolvers<void>();
  let outbound = 0;
  const adapter = new CoreGatewayAdapter({
    origin: coreOrigin, auth,
    serviceAuth: { accessToken: () => { started.resolve(); return credential.promise; }, invalidate: () => {} },
    transport: async () => { outbound++; return Response.json(ais); }
  });
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  const caller = new AbortController();
  const pending = assert.rejects(adapter.getMemberContext(session, caller.signal), { code: "CORE_CANCELLED" });
  await started.promise;
  caller.abort();
  await pending;
  credential.resolve(jwt);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(outbound, 0);
});

test("a timed-out reader cannot start AIS issuance before its timer callback runs", async (t) => {
  let clockReads = 0;
  t.mock.method(performance, "now", () => ++clockReads === 1 ? 0 : clockReads === 2 ? 10 : 1005);
  let sent = 0;
  const auth = new SyntheticCoreMemberAuth({
    localToken, verifiedCardNumber, tenantCode, memberKey: "synthetic-a", tenantKey: tenantCode,
    expiresAt: Date.now() + 60_000
  });
  const observed = new CoreGatewayAdapter({
    origin: coreOrigin, auth, serviceAuth, timeoutMs: 1000,
    transport: async () => { sent++; return Response.json(ais); }
  });
  const session = await observed.resolveSession(localToken);
  assert.ok(session);
  await assert.rejects(observed.getMemberContext(session), { code: "CORE_TIMEOUT" });
  assert.equal(sent, 0);
});

test("AIS rejects static tokens, wrong tenant, expired responses and invalid expiry", async () => {
  for (const invalid of [
    { ...ais, memberToken: "QR-static" }, { ...ais, tenantCode: "another-tenant" },
    { ...ais, expiresAtUtc: new Date(0).toISOString() }, { ...ais, expiresAtUtc: "tomorrow" }
  ]) {
    const { adapter } = fixture(async () => assert.fail("must not read member facts"), 1000, invalid);
    const session = await adapter.resolveSession(localToken);
    assert.ok(session);
    await assert.rejects(adapter.getMemberContext(session), { code: "INVALID_CORE_RESPONSE" });
  }
});

test("an expired AIS grant does not renew behind the same local session", async (t) => {
  const now = Date.now();
  let offset = 0;
  t.mock.method(Date, "now", () => now + offset);
  const issued = { ...ais, expiresAtUtc: new Date(now + 1000).toISOString() };
  const { adapter } = fixture(async () => Response.json({ ...context, sessionExpiresAtUtc: issued.expiresAtUtc }), 1000, issued);
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  await adapter.getMemberContext(session);
  offset = 1000;
  assert.equal(await adapter.resolveSession(localToken), null);
  await assert.rejects(adapter.getMemberContext(session), { code: "VERIFICATION_REQUIRED" });
});

const item = {
  serviceCode: "MRI", serviceName: "MRI", benefitCategory: "Radiology", isCoveredByPolicy: true,
  requiresPreApproval: true, copayPercent: 10, insurerCoveragePercent: 90,
  individualRemainingAmount: 35500, categorySubLimitRemainingAmount: null, indicativeNetworkPriceEgp: null,
  coverageGuidance: "unreviewed diagnostic instructions",
  preExistingPoolRemainingBefore: 880
};

function lookup(query: string, matchedServices: unknown) {
  return Response.json({ memberToken, policyNumber: "private-policy", isReadOnlyLookup: true, searchQuery: query, matchedServices });
}

test("Web chat retrieves Arabic and English services and refreshes the verified follow-up topic", async (t) => {
  const calls: string[] = [];
  const paths: string[] = [];
  const { base, headers } = await web(t, async (input, init) => {
    const request = new Request(input, init);
    const query = new URL(request.url).searchParams.get("query")!;
    assert.equal(request.method, "GET");
    assert.ok(new URL(request.url).pathname.endsWith("/services/coverage"));
    assert.equal(new URL(request.url).searchParams.has("estimatedCost"), false);
    calls.push(query);
    if (query === "CBC") return lookup(query, [{ ...item, serviceName: "Complete blood count", serviceCode: "CBC", copayPercent: 0 }]);
    return lookup(query, [{ ...item, serviceName: "الرنين المغناطيسي", copayPercent: calls.length === 2 ? 20 : 10 }]);
  }, undefined, (path) => paths.push(path));
  async function chat(message: string) {
    const response = await fetch(base + "/v1/chat", { method: "POST", headers, body: JSON.stringify({ message }) });
    assert.equal(response.status, 200);
    return response.json();
  }
  const first = await chat("هل الرنين المغناطيسي مغطى؟");
  assert.equal(first.code, "COVERAGE_RESULT");
  assert.match(first.answer, /نسبة التحمل 10%/);
  assert.match(first.answer, /موافقة مسبقة مطلوبة/);
  const followUp = await chat("وطب نسبة التحمل كام؟");
  assert.match(followUp.answer, /نسبة التحمل 20%/);
  const cbc = await chat("Is CBC covered?");
  assert.match(cbc.answer, /Complete blood count.*Copay: 0%/);
  assert.doesNotMatch(cbc.answer, /private-policy|unreviewed|880/i);
  assert.deepEqual(calls, ["الرنين المغناطيسي", "MRI", "CBC"]);
  assert.equal(paths.filter((path) => path === "/api/AiGateway/session").length, 1);
  assert.equal((await fetch(base + "/v1/member-auth/logout", { method: "POST", headers })).status, 200);
  assert.equal(paths.at(-1), "/api/AiGateway/session/revoke");
  assert.equal((await fetch(base + "/v1/chat", { method: "POST", headers, body: '{"message":"CBC"}' })).status, 401);
});

test("ambiguous, unsupported and invalid service replies fail closed", async (t) => {
  const queries: string[] = [];
  const { base, headers } = await web(t, async (input) => {
    const query = new URL(String(input)).searchParams.get("query")!;
    queries.push(query);
    if (query === "Dental Scaling") return lookup(query, [item, { ...item, serviceCode: "other" }]);
    if (query === "CBC") return lookup(query, [{ ...item, copayPercent: "10" }]);
    return lookup(query, []);
  });
  async function chat(body: Record<string, unknown>, auth = headers) {
    const response = await fetch(base + "/v1/chat", { method: "POST", headers: auth, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }
  assert.equal((await chat({ message: "MRI", memberToken })).status, 400);
  assert.equal((await chat({ message: verifiedCardNumber })).body.code, "CLARIFICATION_NEEDED");
  assert.equal((await chat({ message: "MRI" }, { ...headers, authorization: "Bearer " + "b".repeat(43) })).status, 401);
  assert.equal((await chat({ message: "Is MRI or CBC covered?" })).body.code, "CLARIFICATION_NEEDED");
  assert.equal((await chat({ message: "Dental Scaling" })).body.code, "CLARIFICATION_NEEDED");
  assert.equal((await chat({ message: "unknown procedure" })).body.code, "CLARIFICATION_NEEDED");
  assert.equal((await chat({ message: "CBC" })).body.code, "COVERAGE_UNAVAILABLE");
  assert.deepEqual(queries, ["Dental Scaling", "unknown procedure", "CBC"]);
});
