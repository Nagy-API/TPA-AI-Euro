import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { createWebDemoServer } from "../src/bootstrap/web-demo.ts";
import { CoreGatewayAdapter } from "../src/infrastructure/core-gateway.ts";
import { CoreStaffLogin } from "../src/infrastructure/core-staff-login.ts";
import { SyntheticCoreMemberAuth } from "../src/infrastructure/synthetic-core-member-auth.ts";
import { CoreReadError, type MemberPolicyFacts, type MemberSubLimit } from "../src/ports/core-member.ts";
import { CoreCoverageConversation } from "../src/core-coverage-conversation.ts";
import { CoverageAssistant } from "../src/coverage-assistant.ts";
import { DemoKeywordSelector } from "../src/demo-selector.ts";

const localToken = "a".repeat(43);
const memberToken = "AIS-synthetic-gold";
const verifiedCardNumber = "synthetic-card-a";
const tenantCode = "synthetic-tenant";
const mobileNumber = "01000000000";
function authResponse(role: "Member" | "AiOrchestrator" = "AiOrchestrator", tenant: string | null = null) {
  return { accessToken: role === "Member" ? "synthetic.member.jwt" : jwt, tokenType: "Bearer", role,
    expiresAtUtc: new Date(Date.now() + 60_000).toISOString(), subjectId: "synthetic-subject", displayName: null,
    tenantCode: tenant, memberMaskedToken: null };
}
function otpResponse(cardNumber: string) {
  return { cardNumber, maskedMobile: "01*******00", expiresAtUtc: new Date(Date.now() + 60_000).toISOString(),
    message: "synthetic fixture", devOtpPreview: "123456" };
}
const aisExpires = new Date(Date.now() + 240_000).toISOString().replace(/Z$/, "4567Z");
const timezoneFreeContextExpiry = aisExpires.slice(0, -1);
const ais = { memberToken, tenantCode, expiresAtUtc: aisExpires };
const serviceAuth = { accessToken: async () => jwt, invalidate: () => {} };
const jwt = "synthetic.member.jwt";
const coreOrigin = "http://127.0.0.1";
const context = {
  memberToken, tenantCode, sessionExpiresAtUtc: aisExpires,
  policyNumber: "synthetic-policy-key",
  tierName: "Synthetic Tier A",
  networkName: "Synthetic Network",
  individualAnnualLimit: 77777,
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
const phase2aContext = JSON.parse(readFileSync(new URL("./fixtures/core-phase2a-context.v1.json", import.meta.url), "utf8")) as
  Omit<MemberPolicyFacts, "subLimits"> & { subLimits: readonly (MemberSubLimit & { copayPercent: number })[] };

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

function fixture(transport: typeof fetch, timeoutMs = 1000, issue = ais,
  optionalCapabilities?: ConstructorParameters<typeof CoreGatewayAdapter>[0]["optionalCapabilities"], observe?: (path: string) => void) {
  let now = Date.now();
  const auth = new SyntheticCoreMemberAuth({
    localToken, verifiedCardNumber, tenantCode, memberKey: "synthetic-gold", tenantKey: "synthetic-tenant",
    expiresAt: now + 10_000
  }, () => now);
  const adapter = new CoreGatewayAdapter({
    origin: coreOrigin, auth, serviceAuth, transport: gatewayTransport(transport, issue, observe), timeoutMs, optionalCapabilities
  });
  return { auth, adapter, expire: () => { now += 10_000; } };
}

const fictionalClaim = "CLM-FIXTURE-17";
const fictionalProvider = {
  code: "FIXTURE-PROVIDER", name: "Fictional Clinic", nameAr: "عيادة تجريبية", type: "Clinic", distanceKm: 1.2,
  isInMemberNetwork: true, providerId: 99, latitude: 2, longitude: 3
};
const fictionalClaimStatus = {
  claimNumber: fictionalClaim, memberToken, status: "UnderReview", claimedAmount: 120,
  approvedInsurerAmount: null, memberCopayAmount: 0, createdAtUtc: "2026-12-01T00:00:00Z", reviewedAtUtc: null,
  policyNumber: "FIXTURE-POLICY", serviceDescription: "excluded fixture data"
};

test("Optional Core reads reject by default before any Core request", async () => {
  const paths: string[] = [];
  const { adapter } = fixture(async () => { throw new Error("unexpected read"); }, 1000, ais, undefined, (path) => paths.push(path));
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  await assert.rejects(adapter.findNearestProviders(session, { lat: 2, lng: 3 }), { code: "CAPABILITY_DISABLED" });
  await assert.rejects(adapter.lookupClaim(session, fictionalClaim), { code: "CAPABILITY_DISABLED" });
  assert.deepEqual(paths, []);
});

test("Optional Core provider read validates GPS and network eligibility without enabling claims", async () => {
  let providers: unknown = [fictionalProvider];
  const paths: string[] = [];
  const { adapter, expire } = fixture(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.pathname.endsWith("/context")) return Response.json(context);
    assert.equal(request.method, "GET");
    assert.equal(url.pathname, `/api/AiGateway/${memberToken}/nearest-providers`);
    assert.deepEqual(Object.fromEntries(url.searchParams), { lat: "2", lng: "3", type: "Clinic" });
    return Response.json(providers);
  }, 1000, ais, { nearestProviders: true }, (path) => paths.push(path));
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  for (const query of [{ lat: 91, lng: 3 }, { lat: 2, lng: Infinity }, { lat: 2, lng: 3, type: "invalid" },
    { lat: 2, lng: 3, tenantCode: "other" }, { lng: 3 }]) {
    await assert.rejects(adapter.findNearestProviders(session, query), { code: "INVALID_PROVIDER_QUERY" });
  }
  await assert.rejects(adapter.lookupClaim(session, fictionalClaim), { code: "CAPABILITY_DISABLED" });
  assert.deepEqual(paths, []);
  const query = { lat: 2, lng: 3, type: "Clinic" };
  assert.deepEqual(await adapter.findNearestProviders(session, query), [
    { code: "FIXTURE-PROVIDER", name: "Fictional Clinic", nameAr: "عيادة تجريبية", type: "Clinic", distanceKm: 1.2 }
  ]);
  providers = [];
  assert.deepEqual(await adapter.findNearestProviders(session, query), []);
  for (const response of [[{ ...fictionalProvider, isInMemberNetwork: false }], [{ ...fictionalProvider, distanceKm: -1 }],
    [{ ...fictionalProvider, type: "Hospital" }], null]) {
    providers = response;
    await assert.rejects(adapter.findNearestProviders(session, query), { code: "INVALID_CORE_RESPONSE" });
  }
  expire();
  const before = paths.length;
  await assert.rejects(adapter.findNearestProviders(session, query), { code: "VERIFICATION_REQUIRED" });
  assert.equal(paths.length, before);
});

test("Optional Core claim read validates ownership and projects only approved facts without enabling GPS", async () => {
  let respond = () => Response.json(fictionalClaimStatus);
  let authorizedContext = context;
  const paths: string[] = [];
  const { adapter } = fixture(async (input, init) => {
    const request = new Request(input, init);
    const pathname = new URL(request.url).pathname;
    if (pathname.endsWith("/context")) return Response.json(authorizedContext);
    assert.equal(request.method, "GET");
    assert.equal(pathname, `/api/AiGateway/${memberToken}/claims/${fictionalClaim}`);
    return respond();
  }, 1000, ais, { claimLookup: true }, (path) => paths.push(path));
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  await assert.rejects(adapter.findNearestProviders(session, { lat: 2, lng: 3 }), { code: "CAPABILITY_DISABLED" });
  await assert.rejects(adapter.lookupClaim(session, "not/a/reference"), { code: "INVALID_CLAIM_REFERENCE" });
  await assert.rejects(adapter.lookupClaim({ ...session }, fictionalClaim), { code: "VERIFICATION_REQUIRED" });
  assert.equal(paths.length, 0);
  assert.deepEqual(await adapter.lookupClaim(session, fictionalClaim), {
    claimNumber: fictionalClaim, status: "UnderReview", claimedAmount: 120, approvedInsurerAmount: null,
    memberCopayAmount: 0, createdAtUtc: "2026-12-01T00:00:00.000Z", reviewedAtUtc: null
  });
  authorizedContext = { ...context, tenantCode: "synthetic-wrong-tenant" };
  await assert.rejects(adapter.lookupClaim(session, fictionalClaim), { code: "INVALID_CORE_RESPONSE" });
  assert.ok(paths.at(-1)?.endsWith("/context"));
  authorizedContext = context;
  for (const status of [401, 403, 404]) {
    respond = () => new Response("internal refusal details", { status });
    await assert.rejects(adapter.lookupClaim(session, fictionalClaim), (error: CoreReadError) =>
      error.code === "CLAIM_UNAVAILABLE" && error.diagnostic === undefined);
  }
  for (const response of [{ ...fictionalClaimStatus, memberToken: "AIS-other" }, { ...fictionalClaimStatus, claimNumber: "CLM-OTHER" },
    { ...fictionalClaimStatus, status: "Other" }, { ...fictionalClaimStatus, claimedAmount: "120" }]) {
    respond = () => Response.json(response);
    await assert.rejects(adapter.lookupClaim(session, fictionalClaim), { code: "INVALID_CORE_RESPONSE" });
  }
  const abort = new AbortController();
  respond = () => { abort.abort(); return Response.json(fictionalClaimStatus); };
  await assert.rejects(adapter.lookupClaim(session, fictionalClaim, abort.signal), { code: "CORE_CANCELLED" });
  await adapter.revokeSession(localToken);
  const before = paths.length;
  await assert.rejects(adapter.lookupClaim(session, fictionalClaim), { code: "VERIFICATION_REQUIRED" });
  assert.equal(paths.length, before);
});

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
    ["GET", "/api/AiGateway/" + memberToken + "/context", "error"],
    ["POST", "/api/AiGateway/" + memberToken + "/check-coverage", "error"]
  ]);
  assert.ok(requests.every((request) => request.headers.get("authorization") === "Bearer " + jwt));
  assert.deepEqual(await requests[2].json(), { ...estimate, providerCode: null });
  await assert.rejects(adapter.getCoverage(session, "MRI"), { code: "UNSUPPORTED_SERVICE" });
  assert.equal(requests.length, 3);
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
    const testingContext = badContexts.some((candidate) => candidate === malformed);
    const { adapter } = fixture(async (input) => Response.json(
      !testingContext && String(input).endsWith("/context") ? context : malformed
    ));
    const session = await adapter.resolveSession(localToken);
    assert.ok(session);
    const read = testingContext ? adapter.getMemberContext(session) : adapter.estimateCategoryCoverage(session, estimate);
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
    TPA_CORE_ORIGIN: coreOrigin, TPA_CORE_SYNTHETIC_MEMBERS: JSON.stringify([
      { cardNumber: verifiedCardNumber, mobileNumber, tenantCode, subjectId: "synthetic-subject" }
    ]),
    TPA_CORE_STAFF_USERNAME: "synthetic-service-account", TPA_CORE_STAFF_PASSWORD: "synthetic-password"
  };
}

async function authPost(base: string, path: string, input: unknown) {
  return fetch(base + "/v1/member-auth/" + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input)
  });
}

async function verifyThroughWeb(base: string, cardNumber: string, mobile: string): Promise<string> {
  const requested = await authPost(base, "challenges", { cardNumber, mobileNumber: mobile });
  assert.equal(requested.status, 202);
  const challenge = await requested.json();
  assert.deepEqual(Object.keys(challenge), ["challengeId"]);
  const verified = await authPost(base, "challenges/" + challenge.challengeId + "/verify", { oneTimeCode: "123456" });
  assert.equal(verified.status, 200);
  const session = await verified.json();
  assert.deepEqual(Object.keys(session).sort(), ["sessionExpiresAt", "sessionToken"]);
  assert.match(session.sessionToken, /^[A-Za-z0-9_-]{43}$/);
  return session.sessionToken;
}

async function web(
  t: TestContext, transport: typeof fetch, report?: (event: unknown) => void, observe?: (path: string) => void,
  envOverrides?: NodeJS.ProcessEnv, memberTenant: string | null = tenantCode, reportDiagnostic?: (event: unknown) => void
) {
  const gateway = gatewayTransport(transport, ais, observe);
  const server = createWebDemoServer({ ...env(), ...envOverrides }, () => { throw new Error("provider must never run"); },
    { transport: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/request-otp")) return Response.json(otpResponse(verifiedCardNumber));
      if (path.endsWith("/verify-otp")) return Response.json(authResponse("Member", memberTenant));
      return gateway(input, init);
    }, serviceAuth, report, reportDiagnostic });
  server.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port;
  const sessionToken = await verifyThroughWeb(base, verifiedCardNumber, mobileNumber);
  const headers = { authorization: "Bearer " + sessionToken, "content-type": "application/json" };
  return { base, headers };
}

test("Optional Core reads have no Web routes or chat dispatch even with both adapter capabilities enabled", async (t) => {
  for (const envOverrides of [{}, { TPA_CORE_ENABLE_NEAREST_PROVIDERS: "true", TPA_CORE_ENABLE_CLAIM_LOOKUP: "true" }]) {
    const calls: string[] = [];
    const { base, headers } = await web(t, async () => { throw new Error("unexpected Core request"); },
      undefined, (path) => calls.push(path), envOverrides);
    for (const route of ["/v1/member/nearest-providers?lat=2&lng=3", `/v1/member/claims/${fictionalClaim}`]) {
      assert.equal((await fetch(base + route, { headers })).status, 404);
    }
    for (const message of ["Where is the nearest clinic?", "Show my claim history"]) {
      const response = await fetch(base + "/v1/chat", {
        method: "POST", headers, body: JSON.stringify({ message })
      });
      assert.equal((await response.json()).code, "PORTAL_NAVIGATION");
    }
    assert.deepEqual(calls, []);
  }
});

test("the Web entry point serves Core facts deterministically without calling inference", async (t) => {
  const { base, headers } = await web(t, async (input) =>
    Response.json(String(input).endsWith("/context") ? context : coverage));
  const member = await fetch(base + "/v1/member/context", { headers });
  assert.equal(member.status, 200);
  const balanceBeforeEstimate = await member.json();
  assert.deepEqual(balanceBeforeEstimate, { individualRemainingAmount: 35500 });
  const result = await fetch(base + "/v1/member/coverage-estimate", {
    method: "POST", headers, body: JSON.stringify(estimate)
  });
  assert.equal(result.status, 200);
  const reply = await result.json();
  assert.deepEqual(reply, {
    code: "CATEGORY_COVERAGE_ESTIMATE",
    answer: "Radiology category estimate for the supplied cost of 1,500 EGP. Eligible: yes. Covered at category level: yes. Prior approval required: yes. Copay: 10%. Member share: 150 EGP. Insurer share: 1,350 EGP. Individual remaining balance for the annual policy period before estimate: 35,500 EGP. No separate category sublimit applies. Service-specific coverage remains unconfirmed."
  });
  const afterEstimate = await fetch(base + "/v1/member/context", { headers });
  assert.equal(afterEstimate.status, 200);
  assert.deepEqual(await afterEstimate.json(), balanceBeforeEstimate);
  const logout = await fetch(base + "/v1/member-auth/logout", { method: "POST", headers });
  assert.equal(logout.status, 200);
  assert.equal((await fetch(base + "/v1/member/context", { headers })).status, 401);
});

test("Core Web chat reads only the requested balance or policy tier with a fresh scoped GET", async (t) => {
  const reads: string[] = [];
  let balance = 35500.25;
  let tierName = "Synthetic Tier A";
  const { base, headers } = await web(t, async (input, init) => {
    const request = new Request(input, init);
    const { pathname, search } = new URL(request.url);
    reads.push(pathname);
    assert.equal(request.method, "GET");
    assert.equal(pathname, "/api/AiGateway/" + memberToken + "/context");
    assert.equal(search, "");
    return Response.json({ ...context, individualRemainingAmount: balance, tierName });
  });
  const chat = (message: string) => fetch(base + "/v1/chat", {
    method: "POST", headers, body: JSON.stringify({ message })
  });
  const englishBalance = await chat("How much is left in my insurance balance?");
  assert.equal(englishBalance.status, 200);
  assert.deepEqual(await englishBalance.json(), {
    code: "MEMBER_BALANCE_RESULT", answer: "Your individual remaining balance for the annual policy period is 35,500.25 EGP."
  });
  balance = 0;
  assert.deepEqual(await (await chat("متبقي كام في رصيدي؟")).json(), {
    code: "MEMBER_BALANCE_RESULT", answer: "رصيدك الفردي المتبقي خلال مدة الوثيقة السنوية 0 جنيه مصري."
  });
  assert.deepEqual(await (await chat("What is my policy tier?")).json(), {
    code: "POLICY_TIER_RESULT", answer: "Your policy tier is Synthetic Tier A."
  });
  tierName = "Synthetic Tier B";
  assert.equal((await (await chat("What is the tier of my policy?")).json()).code, "POLICY_TIER_RESULT");
  assert.deepEqual(await (await chat("فئة وثيقتي إيه؟")).json(), {
    code: "POLICY_TIER_RESULT", answer: "فئة وثيقتك Synthetic Tier B."
  });
  for (const message of ["What is my policy type?", "نوع وثيقتي إيه؟"]) {
    assert.equal((await (await chat(message)).json()).code, "OUT_OF_SCOPE");
  }
  assert.equal(reads.length, 5);
});

test("Phase 2A answers scoped bilingual member and policy questions without releasing adjacent fields", async () => {
  const requests: string[] = [];
  const { adapter } = fixture(async (input, init) => {
    const request = new Request(input, init);
    requests.push(request.method + " " + new URL(request.url).pathname);
    return Response.json({ ...context, ...phase2aContext, cardNumber: "hidden-card", fullName: "hidden-name",
      companyAggregatePoolRemaining: 99999, internalNotes: "hidden-notes" });
  });
  const assistant = new CoverageAssistant(adapter, new DemoKeywordSelector(), undefined, undefined, undefined,
    new CoreCoverageConversation(adapter));
  const questions: [string, RegExp, RegExp?][] = [
    ["What is my individual annual limit?", /annual limit.*62,000 EGP/i, /31,450|15%/],
    ["الحد السنوي الفردي بتاعي كام؟", /الحد السنوي الفردي.*62,000 جنيه مصري/u, /31,450/],
    ["How much is left in my insurance balance?", /annual policy period.*31,450.25 EGP/i, /62,000/],
    ["What's my policy number?", /SYNTHETIC-PLAN-A/, /Synthetic Tier/],
    ["رقم وثيقتي إيه؟", /رقم وثيقتك.*SYNTHETIC-PLAN-A/u],
    ["What is my medical network?", /Synthetic Network/, /SYNTHETIC-PLAN-A/],
    ["اسم الشبكة الطبية إيه؟", /الشبكة الطبية.*Synthetic Network/u],
    ["What is my membership status?", /membership status.*active/i, /policy.*active|session.*active/i],
    ["حالة عضويتي إيه؟", /حالة عضويتك.*نشطة/u],
    ["What is my default co-pay?", /policy.*default co-pay.*15%/i, /25%/],
    ["نسبة التحمل الافتراضية كام؟", /التحمل الافتراضية.*15%/u, /25%/],
    ["What are my policy exclusions?", /Synthetic exclusion A.*Synthetic exclusion B/s, /SYNTHETIC-PLAN-A/],
    ["إيه استثناءات وثيقتي؟", /استثناءات وثيقتك.*Synthetic exclusion A/su],
    ["What is my dental sub-limit?", /Dental.*4,100 EGP/s, /600 EGP|3,500|31,450/],
    ["How much have I used of my dental sub-limit?", /Dental.*600 EGP/s, /4,100|3,500/],
    ["المتبقي من الحد الفرعي للأسنان كام؟", /الأسنان.*3,500 جنيه مصري/su, /4,100|600 EGP/],
    ["تفاصيل الحد الفرعي للأسنان؟", /4,100 جنيه مصري.*600 جنيه مصري.*3,500 جنيه مصري/u],
    ["What's left of my optical sub-limit?", /covered.*exhausted.*0 EGP/is, /excluded/i],
    ["What is my cosmetic sub-limit?", /explicitly excluded/i, /0 EGP/],
    ["Is cosmetic excluded from my policy?", /explicitly excluded/i, /0 EGP/],
    ["Are cosmetic procedures excluded?", /explicitly excluded/i, /0 EGP/],
    ["Is optical excluded?", /covered.*exhausted.*0 EGP/i],
    ["هل الأسنان مستثناة؟", /الأسنان.*ضمن الفئات المدرجة/u, /4,100|3,500/]
  ];
  for (const [message, expected, forbidden] of questions) {
    const reply = await assistant.answer(localToken, message);
    assert.equal(reply.status, 200, message);
    assert.match(reply.answer, expected, message);
    if (forbidden) assert.doesNotMatch(reply.answer, forbidden, message);
    assert.doesNotMatch(JSON.stringify(reply), /hidden-|99,999|99999|AIS-synthetic|synthetic-tenant/);
  }
  assert.equal(requests.length, questions.length);
  assert.ok(requests.every((request) => request === "GET /api/AiGateway/" + memberToken + "/context"));
});

test("Phase 2A distinguishes missing, empty, unknown, malformed and zero policy values", async () => {
  let body: Record<string, unknown> = { ...context, ...phase2aContext };
  let reads = 0;
  const { adapter } = fixture(async () => {
    reads++;
    return Response.json(body);
  });
  const assistant = new CoverageAssistant(adapter, new DemoKeywordSelector(), undefined, undefined, undefined,
    new CoreCoverageConversation(adapter));
  const chat = (message: string) => assistant.answer(localToken, message);
  assert.equal((await chat("What is my aquatic therapy sub-limit?")).code, "MEMBER_CATEGORY_UNKNOWN");
  assert.equal((await chat("Is my policy active?")).code, "POLICY_VALIDITY_UNAVAILABLE");
  assert.equal((await chat("Policy status?")).code, "POLICY_VALIDITY_UNAVAILABLE");
  assert.equal((await chat("My policy number is SYNTHETIC-12345")).code, "PRIVATE_INPUT");
  assert.equal((await chat("Show me my wife's policy number")).code, "PRIVATE_INPUT");
  assert.equal(reads, 0);
  assert.match((await chat("What is my radiology sub-limit?")).answer, /no sub-limit information/i);
  for (const value of [undefined, null]) {
    body = { ...context, ...phase2aContext, subLimits: value, policyExclusions: value,
      individualRemainingAmount: value, individualAnnualLimit: value, defaultCopayPercent: value };
    for (const message of ["What is my dental sub-limit?", "What are my policy exclusions?", "What is my remaining balance?",
      "What is my individual annual limit?", "What is my default co-pay?"]) {
      assert.match((await chat(message)).answer, /unavailable/i, message);
    }
  }
  body = { ...context, ...phase2aContext, subLimits: [], policyExclusions: [], defaultCopayPercent: 0 };
  assert.match((await chat("What is my dental sub-limit?")).answer, /no configured category-specific sub-limits/i);
  assert.match((await chat("What are my policy exclusions?")).answer, /no exclusions listed/i);
  assert.match((await chat("What is my default co-pay?")).answer, /0%/);
  for (const subLimits of [{}, [{ category: "Dental", remainingAmount: "0" }],
    [{ ...phase2aContext.subLimits[0], remainingAmount: -1 }], [phase2aContext.subLimits[0], phase2aContext.subLimits[0]]]) {
    body = { ...context, subLimits };
    assert.equal((await chat("What is my dental sub-limit?")).status, 503);
  }
  body = { ...context, policyExclusions: ["private line\nraw content"] };
  assert.equal((await chat("What are my policy exclusions?")).status, 503);
  body = { ...context, ...phase2aContext, defaultCopayPercent: 101 };
  assert.equal((await chat("What is my default co-pay?")).status, 503);
  assert.equal((await chat("What is my policy number?")).status, 200);
});

test("Phase 2A routes lists to the portal without reads, URLs or state changes", async () => {
  let reads = 0;
  const { adapter } = fixture(async () => { reads++; return Response.json(context); });
  const assistant = new CoverageAssistant(adapter, new DemoKeywordSelector(), undefined, undefined, undefined,
    new CoreCoverageConversation(adapter));
  for (const message of ["Show all my claims", "Filter my claims by date", "Show my claim history", "عايز قائمة الموافقات المسبقة",
    "Show my preapproval history", "Find the nearest hospital", "Provider directory", "Show all hospitals", "Show me in-network providers",
    "Which hospitals are in my network?", "Where can I get an MRI?"]) {
    const response = await assistant.answer(localToken, message);
    assert.equal(response.code, "PORTAL_NAVIGATION", message);
    assert.match(response.answer, /portal|بوابة/u);
    assert.doesNotMatch(response.answer, /https?:|SYNTHETIC/i);
  }
  assert.equal(reads, 0);
});

test("Phase 2A suppresses policy facts on foreign context, upstream revocation and cancellation", async () => {
  let response = () => Response.json({ ...context, ...phase2aContext });
  const { adapter } = fixture(async () => response());
  const assistant = new CoverageAssistant(adapter, new DemoKeywordSelector(), undefined, undefined, undefined,
    new CoreCoverageConversation(adapter));
  const message = "What are my policy exclusions?";
  for (const wrongScope of [{ tenantCode: "foreign-tenant" }, { memberToken: "AIS-foreign-member" }]) {
    response = () => Response.json({ ...context, ...phase2aContext, ...wrongScope });
    const reply = await assistant.answer(localToken, message);
    assert.equal(reply.status, 503);
    assert.doesNotMatch(reply.answer, /foreign|exclusion/i);
  }
  response = () => new Response("private upstream revocation detail", { status: 401 });
  const revoked = await assistant.answer(localToken, message);
  assert.equal(revoked.status, 401);
  assert.doesNotMatch(revoked.answer, /private|exclusion/i);
  const controller = new AbortController();
  response = () => {
    controller.abort();
    return Response.json({ ...context, ...phase2aContext });
  };
  const cancelled = await assistant.answer(localToken, message, controller.signal);
  assert.equal(cancelled.code, "CHAT_TIMEOUT");
  assert.doesNotMatch(cancelled.answer, /exclusion/i);
});

test("Core Web member questions deny invalid bearers, third-party requests and scope overrides", async (t) => {
  const calls: string[] = [];
  const { base, headers } = await web(t, async () => Response.json(context), undefined, (path) => calls.push(path));
  const chat = (body: Record<string, unknown>, auth: Record<string, string>) => fetch(base + "/v1/chat", {
    method: "POST", headers: auth, body: JSON.stringify(body)
  });
  for (const message of ["What is my remaining balance?", "What is my policy tier?", "What is my policy number?", "What is my dental sub-limit?"]) {
    for (const authorization of ["", "Bearer " + memberToken, "Bearer " + "b".repeat(43)]) {
      assert.equal((await chat({ message }, { ...headers, authorization })).status, 401);
    }
    for (const field of ["tenantCode", "memberId", "url"]) {
      assert.equal((await chat({ message, [field]: "synthetic-other" }, headers)).status, 400);
    }
  }
  assert.equal((await (await chat({ message: "What is my wife's balance?" }, headers)).json()).code, "OUT_OF_SCOPE");
  assert.equal((await (await chat({ message: "رصيد ابني المتبقي كام؟" }, headers)).json()).code, "OUT_OF_SCOPE");
  assert.equal((await (await chat({ message: "My balance for member ID 123456789" }, headers)).json()).code, "PRIVATE_INPUT");
  assert.equal((await fetch(base + "/v1/member-auth/logout", { method: "POST", headers })).status, 200);
  assert.equal((await chat({ message: "My balance" }, headers)).status, 401);
  assert.deepEqual(calls, []);
});

test("Core member questions fail closed on wrong scope, malformed fields and upstream errors", async (t) => {
  let response = () => Response.json(context);
  const { base, headers } = await web(t, async (input) => {
    assert.match(String(input), /\/context$/);
    return response();
  });
  const chat = async (message: string) => {
    const reply = await fetch(base + "/v1/chat", { method: "POST", headers, body: JSON.stringify({ message }) });
    return { status: reply.status, ...await reply.json() };
  };
  for (const body of [
    { ...context, tenantCode: "synthetic-other-tenant" },
    { ...context, memberToken: "AIS-synthetic-other", individualRemainingAmount: 314159 },
    { ...context, individualRemainingAmount: "314159" }
  ]) {
    response = () => Response.json(body);
    assert.deepEqual(await chat("What is my remaining balance?"), {
      status: 503, code: "MEMBER_CONTEXT_UNAVAILABLE",
      answer: "The data is temporarily unavailable. Try again or contact customer service. (Demo data)"
    });
  }
  for (const tierName of [null, undefined]) {
    response = () => Response.json({ ...context, tierName });
    const unavailable = await chat("فئة وثيقتي إيه؟");
    assert.equal(unavailable.status, 200);
    assert.equal(unavailable.code, "POLICY_TIER_UNAVAILABLE");
    assert.match(unavailable.answer, /مش متاحة/u);
    assert.doesNotMatch(unavailable.answer, /35500|35,500|synthetic/i);
  }
  for (const body of [{ ...context, tierName: 7 }, { ...context, tierName: "Line 1\nLine 2" },
    { ...context, tierName: "   " }, { ...context, tenantCode: "synthetic-other-tenant" }]) {
    response = () => Response.json(body);
    assert.equal((await chat("What is my policy tier?")).code, "MEMBER_CONTEXT_UNAVAILABLE");
  }
  response = () => Response.json({ ...context, individualRemainingAmount: undefined });
  assert.equal((await chat("What is my policy tier?")).code, "POLICY_TIER_RESULT");
  response = () => new Response("private upstream detail", { status: 503 });
  const failed = await chat("What is my policy tier?");
  assert.equal(failed.status, 503);
  assert.equal(failed.code, "MEMBER_CONTEXT_UNAVAILABLE");
  assert.doesNotMatch(failed.answer, /private|Synthetic Tier|35,500/);
});

test("Core member chat refuses balance release if the verified session expires during the context read", async () => {
  let reads = 0;
  const { adapter, expire } = fixture(async () => {
    reads++;
    expire();
    return Response.json(context);
  });
  const assistant = new CoverageAssistant(adapter, new DemoKeywordSelector(), undefined, undefined, undefined,
    new CoreCoverageConversation(adapter));
  assert.equal((await assistant.answer(localToken, "What is my balance?")).status, 401);
  assert.equal((await assistant.answer(localToken, "What is my policy tier?")).status, 401);
  assert.equal(reads, 1);
});

test("an ambiguous balance follow-up keeps the active Core service or list, while explicit individual balance uses context", async (t) => {
  const searches: string[] = [];
  let contextReads = 0;
  const { base, headers } = await web(t, async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/context")) {
      contextReads++;
      return Response.json(context);
    }
    const query = url.searchParams.get("query")!;
    searches.push(query);
    return lookup(query, [{ ...item, serviceCode: "MRI-A", categorySubLimitRemainingAmount: 825 },
      { ...item, serviceCode: "MRI-B", serviceName: "MRI with contrast" }]);
  });
  const chat = async (message: string) => (await fetch(base + "/v1/chat", {
    method: "POST", headers, body: JSON.stringify({ message })
  })).json();
  const pending = await chat("Is MRI covered?");
  assert.equal(pending.code, "SERVICE_CHOICES");
  const annual = await chat("What is my individual annual limit?");
  assert.match(annual.answer, /77,777 EGP/);
  assert.deepEqual(annual.choices, pending.choices);
  const ambiguousQuestions = ["What is my remaining balance?", "My remaining balance?", "رصيدي المتبقي كام؟"];
  for (const question of ambiguousQuestions) assert.equal((await chat(question)).code, "SERVICE_CHOICES");
  assert.deepEqual(searches, ["MRI"]);
  assert.equal((await chat("Option 1")).code, "COVERAGE_RESULT");
  for (const question of ambiguousQuestions) {
    const followUp = await chat(question);
    assert.equal(followUp.code, "COVERAGE_RESULT");
    assert.match(followUp.answer, /(?:Remaining category sublimit: 825 EGP|الحد الفرعي المتبقي للفئة 825 جنيه مصري)\./u);
  }
  assert.equal((await chat("متبقي كام في رصيدي الفردي؟")).code, "MEMBER_BALANCE_RESULT");
  const serviceFollowUp = await chat("What is my remaining balance?");
  assert.equal(serviceFollowUp.code, "COVERAGE_RESULT");
  assert.match(serviceFollowUp.answer, /Remaining category sublimit: 825 EGP/u);
  assert.deepEqual(searches, ["MRI", "MRI-A", "MRI-A", "MRI-A", "MRI-A", "MRI-A"]);
  assert.equal(contextReads, 8);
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
  const { base, headers } = await web(t, async (input) => Response.json(String(input).endsWith("/context") ? context :
    { ...coverage, estimatedCost: 1e-22, subLimitRemainingBefore: 0 }));
  const response = await fetch(base + "/v1/member/coverage-estimate", {
    method: "POST", headers, body: JSON.stringify({ ...estimate, estimatedCost: 1e-22 })
  });
  assert.equal(response.status, 200);
  const reply = await response.json();
  assert.match(reply.answer, /supplied cost of 1e-22/);
  assert.match(reply.answer, /Sublimit before estimate: 0 EGP\./);
});

test("Core Web mode requires a synthetic development grant and a private origin", () => {
  for (const overrides of [{ NODE_ENV: "production" }, { TPA_CORE_SYNTHETIC_DEV: undefined },
    { TPA_CORE_SYNTHETIC_MEMBERS: undefined }, { TPA_CORE_ORIGIN: "https://example.com" }, { ENABLE_DEMO_AUTH: "true" },
    { TPA_CORE_SYNTHETIC_MEMBERS: "[]" }, { TPA_CORE_ORIGIN: "http://192.0.2.1" }]) {
    assert.throws(() => createWebDemoServer({ ...env(), ...overrides }, undefined, { serviceAuth }), /CORE_(MODE|CONFIG)_REJECTED/);
  }
});

test("ordinary Core startup fails closed without dedicated staff credentials", () => {
  assert.throws(() => createWebDemoServer({ ...env(), TPA_CORE_STAFF_PASSWORD: undefined }), /CORE_CONFIG_REJECTED/);
});

test("a Core OTP request failure returns the same public challenge as an unknown account", async (t) => {
  const events: unknown[] = [];
  const server = createWebDemoServer(env(), undefined, {
    serviceAuth, report: (event) => events.push(event), transport: async () => new Response(null, { status: 503 })
  });
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/v1/member-auth/challenges`;
  const request = (cardNumber: string) => fetch(url, {
    method: "POST", body: JSON.stringify({ cardNumber, mobileNumber })
  });
  for (const cardNumber of [verifiedCardNumber, "unknown-synthetic-card"]) {
    const response = await request(cardNumber);
    assert.equal(response.status, 202);
    const result = await response.json();
    assert.deepEqual(Object.keys(result), ["challengeId"]);
    assert.match(result.challengeId, /^[A-Za-z0-9_-]{43}$/);
  }
  assert.equal((await request("invalid card")).status, 400);
  assert.deepEqual(events, [{ operation: "otp-request", code: "CORE_AUTH_UNAVAILABLE" }]);
});

test("Core OTP verification failures use the same response as a decoy challenge", async (t) => {
  const events: unknown[] = [];
  const server = createWebDemoServer(env(), undefined, {
    serviceAuth, report: (event) => events.push(event),
    transport: async (input) => String(input).endsWith("/request-otp")
      ? Response.json(otpResponse(verifiedCardNumber)) : new Response(null, { status: 503 })
  });
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  for (const cardNumber of [verifiedCardNumber, "unknown-synthetic-card"]) {
    const challenge = await (await authPost(base, "challenges", { cardNumber, mobileNumber })).json();
    const reply = await authPost(base, "challenges/" + challenge.challengeId + "/verify", { oneTimeCode: "123456" });
    assert.equal(reply.status, 401);
    assert.deepEqual(await reply.json(), { error: "VERIFICATION_FAILED" });
  }
  assert.deepEqual(events, [{ operation: "otp-verify", code: "CORE_AUTH_UNAVAILABLE" }]);
});

test("ordinary Web composition gates AIS on OTP and isolates concurrent member sessions", async (t) => {
  const other = { cardNumber: "synthetic-card-b", mobileNumber: "01000000001", tenantCode: "synthetic-tenant-b", subjectId: "2" };
  const primary = { cardNumber: verifiedCardNumber, mobileNumber, tenantCode, subjectId: "1" };
  const peer = { cardNumber: "synthetic-card-c", mobileNumber: "01000000002", tenantCode, subjectId: "3" };
  const accounts = [primary, other, peer];
  const calls: string[] = [];
  let staffLogins = 0;
  let deliveredPreviews = 0;
  const server = createWebDemoServer({
    ...env(), TPA_CORE_SYNTHETIC_MEMBERS: JSON.stringify(accounts), TPA_CORE_OPERATOR_OTP_PREVIEW: "true"
  }, undefined, {
    deliverOperatorOtp: () => { deliveredPreviews++; },
    transport: async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      calls.push(path);
      if (path.endsWith("/staff-login")) {
        assert.deepEqual(await request.json(), { username: "synthetic-service-account", password: "synthetic-password" });
        staffLogins++;
        return Response.json(authResponse());
      }
      if (path.includes("/member/")) {
        assert.equal(request.headers.has("authorization"), false);
        const body = await request.json();
        const account = accounts.find((item) => item.cardNumber === body.cardNumber);
        assert.ok(account);
        if (path.endsWith("/request-otp")) {
          assert.equal(body.mobileNumber, account.mobileNumber);
          return Response.json(otpResponse(account.cardNumber));
        }
        if (body.otpCode !== "123456") return new Response(null, { status: 401 });
        return Response.json({ ...authResponse("Member", account.tenantCode), subjectId: account.subjectId });
      }
      assert.equal(request.headers.get("authorization"), "Bearer " + jwt);
      if (path.endsWith("/session")) {
        const body = await request.json();
        const account = accounts.find((item) => item.cardNumber === body.verifiedCardNumber);
        assert.ok(account);
        return Response.json({ memberToken: "AIS-" + account.cardNumber, tenantCode: account.tenantCode, expiresAtUtc: aisExpires });
      }
      if (path.endsWith("/revoke")) {
        const body = await request.json();
        assert.equal(body.memberToken, "AIS-" + primary.cardNumber);
        return Response.json({ memberToken: body.memberToken, isRevoked: true, revokedAtUtc: new Date().toISOString() });
      }
      const account = accounts.find((item) => path === "/api/AiGateway/AIS-" + item.cardNumber + "/context");
      assert.ok(account);
      return Response.json({
        memberToken: "AIS-" + account.cardNumber, tenantCode: account.tenantCode, sessionExpiresAtUtc: aisExpires,
        individualRemainingAmount: account === primary ? 120 : account === other ? 340 : 560
      });
    }
  });
  server.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port;
  const html = await (await fetch(base + "/demo")).text();
  assert.match(html, /data-core-mode="true"/);
  assert.doesNotMatch(html, /M-DEMO-002|synthetic-card-a|synthetic-password/);
  const deny = await fetch(base + "/v1/member/context");
  assert.equal(deny.status, 401);
  const fakeChallenge = await authPost(base, "challenges", { cardNumber: primary.cardNumber, mobileNumber: other.mobileNumber });
  assert.equal(fakeChallenge.status, 202);
  assert.equal((await authPost(base, "challenges/" + (await fakeChallenge.json()).challengeId + "/verify", {
    oneTimeCode: "123456"
  })).status, 401);
  assert.equal(calls.length, 0);
  assert.equal(deliveredPreviews, 0);
  const [tokenA, tokenB, tokenC] = await Promise.all(accounts.map((item) => verifyThroughWeb(base, item.cardNumber, item.mobileNumber)));
  assert.equal(new Set([tokenA, tokenB, tokenC]).size, 3);
  assert.equal(deliveredPreviews, 3);
  assert.equal(calls.some((path) => path.includes("AiGateway") || path.endsWith("/staff-login")), false);
  const headers = (token: string) => ({ authorization: "Bearer " + token });
  const read = (token: string) => fetch(base + "/v1/member/context", { headers: headers(token) });
  const [a, b, c] = await Promise.all([read(tokenA), read(tokenB), read(tokenC)]);
  assert.deepEqual(await a.json(), { individualRemainingAmount: 120 });
  assert.deepEqual(await b.json(), { individualRemainingAmount: 340 });
  assert.deepEqual(await c.json(), { individualRemainingAmount: 560 });
  const balance = (token: string) => fetch(base + "/v1/chat", {
    method: "POST", headers: { ...headers(token), "content-type": "application/json" },
    body: JSON.stringify({ message: "What is my individual remaining balance?" })
  });
  const scopedBalances = await Promise.all([tokenA, tokenB, tokenC].map(async (token) => (await balance(token)).json()));
  assert.deepEqual(scopedBalances.map((reply) => reply.answer), [
    "Your individual remaining balance for the annual policy period is 120 EGP.",
    "Your individual remaining balance for the annual policy period is 340 EGP.",
    "Your individual remaining balance for the annual policy period is 560 EGP."
  ]);
  assert.equal(staffLogins, 1);
  assert.equal((await fetch(base + "/v1/member-auth/logout", { method: "POST", headers: headers(tokenA) })).status, 200);
  assert.equal((await read(tokenA)).status, 401);
  assert.deepEqual(await (await read(tokenB)).json(), { individualRemainingAmount: 340 });
  assert.deepEqual(await (await read(tokenC)).json(), { individualRemainingAmount: 560 });
});

test("staff login decodes the Core response and caches only a valid AiOrchestrator credential", async () => {
  const payload = authResponse();
  let logins = 0;
  const login = new CoreStaffLogin(coreOrigin, "synthetic-service-account", "synthetic-password", async (input, init) => {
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
  const valid = authResponse();
  const { signal } = new AbortController();
  for (const invalid of [
    { ...valid, role: "TpaAdmin" }, { ...valid, expiresAtUtc: new Date(0).toISOString() }, { ...valid, accessToken: "private invalid credential" }
  ]) {
    const login = new CoreStaffLogin(coreOrigin, "synthetic-service-account", "synthetic-password",
      async () => Response.json(invalid));
    await assert.rejects(login.accessToken(signal), { code: "CORE_AUTH_UNAVAILABLE", message: "CORE_AUTH_UNAVAILABLE" });
  }
  const rejected = new CoreStaffLogin(coreOrigin, "synthetic-service-account", "synthetic-password",
    async () => new Response("private upstream credentials", { status: 401 }));
  await assert.rejects(rejected.accessToken(signal), { code: "CORE_AUTH_UNAVAILABLE", message: "CORE_AUTH_UNAVAILABLE" });
});

test("authorization failure in service login blocks AIS issuance", async () => {
  const auth = new SyntheticCoreMemberAuth({
    localToken, verifiedCardNumber, tenantCode, memberKey: "synthetic-a", tenantKey: tenantCode,
    expiresAt: Date.now() + 60_000
  });
  const login = new CoreStaffLogin(coreOrigin, "synthetic-service-account", "synthetic-password",
    async () => new Response(null, { status: 401 }));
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

test("remote authorization failure during revocation is retryable, unlike an unknown local session", async () => {
  const auth = new SyntheticCoreMemberAuth({
    localToken, verifiedCardNumber, tenantCode, memberKey: "synthetic-a", tenantKey: tenantCode,
    expiresAt: Date.now() + 60_000
  });
  let revocations = 0;
  const transport: typeof fetch = async (input, init) => {
    if (String(input).endsWith("/session/revoke") && ++revocations === 1) return new Response(null, { status: 401 });
    return gatewayTransport(async () => Response.json(context))(input, init);
  };
  const adapter = new CoreGatewayAdapter({ origin: coreOrigin, auth, serviceAuth, transport });
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  await adapter.getMemberContext(session);
  await assert.rejects(adapter.revokeSession(localToken), { code: "CORE_UNAVAILABLE" });
  assert.equal(await adapter.resolveSession(localToken), null);
  await Promise.all([adapter.revokeSession(localToken), adapter.revokeSession(localToken)]);
  await assert.rejects(adapter.revokeSession("z".repeat(43)), { code: "VERIFICATION_REQUIRED" });
  assert.equal(revocations, 2);
});

test("a lost AIS issuance response prevents reissue and leaves upstream logout unconfirmed", async () => {
  const auth = new SyntheticCoreMemberAuth({
    localToken, verifiedCardNumber, tenantCode, memberKey: "synthetic-a", tenantKey: tenantCode,
    expiresAt: Date.now() + 60_000
  });
  const calls: string[] = [];
  const adapter = new CoreGatewayAdapter({
    origin: coreOrigin, auth, serviceAuth, transport: async (input) => {
      const path = new URL(String(input)).pathname;
      calls.push(path);
      throw new TypeError("Synthetic issuance response lost after dispatch");
    }
  });
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  await assert.rejects(adapter.getMemberContext(session), { code: "CORE_UNAVAILABLE" });
  await assert.rejects(adapter.getMemberContext(session), { code: "CORE_UNAVAILABLE" });
  const logout = () => assert.rejects(adapter.revokeSession(localToken), { code: "CORE_UNAVAILABLE" });
  await Promise.all([logout(), logout()]);
  await logout();
  assert.equal(await adapter.resolveSession(localToken), null);
  assert.deepEqual(calls, ["/api/AiGateway/session"]);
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

test("logout revokes a newly issued AIS token rejected for a tenant mismatch", async () => {
  const auth = new SyntheticCoreMemberAuth({
    localToken, verifiedCardNumber, tenantCode, memberKey: "synthetic-a", tenantKey: tenantCode,
    expiresAt: Date.now() + 60_000
  });
  const paths: string[] = [];
  const transport = gatewayTransport(async () => assert.fail("must not read member facts"),
    { ...ais, tenantCode: "another-tenant" }, (path) => paths.push(path));
  const adapter = new CoreGatewayAdapter({ origin: coreOrigin, auth, serviceAuth, transport });
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  await assert.rejects(adapter.getMemberContext(session), { code: "INVALID_CORE_RESPONSE" });
  await assert.rejects(adapter.estimateCategoryCoverage(session, estimate), { code: "INVALID_CORE_RESPONSE" });
  await adapter.revokeSession(localToken);
  assert.equal(await adapter.resolveSession(localToken), null);
  assert.deepEqual(paths, ["/api/AiGateway/session", "/api/AiGateway/session/revoke"]);
});

test("logout revokes a rejected AIS token when its expiry cannot be trusted", async () => {
  for (const expiresAtUtc of ["tomorrow", new Date(Date.now() + 31 * 60_000).toISOString()]) {
    const auth = new SyntheticCoreMemberAuth({
      localToken, verifiedCardNumber, tenantCode, memberKey: "synthetic-a", tenantKey: tenantCode,
      expiresAt: Date.now() + 60_000
    });
    const paths: string[] = [];
    const transport = gatewayTransport(async () => assert.fail("must not read member facts"),
      { ...ais, expiresAtUtc }, (path) => paths.push(path));
    const adapter = new CoreGatewayAdapter({ origin: coreOrigin, auth, serviceAuth, transport });
    const session = await adapter.resolveSession(localToken);
    assert.ok(session);
    await assert.rejects(adapter.getMemberContext(session), { code: "INVALID_CORE_RESPONSE" });
    await assert.rejects(adapter.estimateCategoryCoverage(session, estimate), { code: "INVALID_CORE_RESPONSE" });
    await adapter.revokeSession(localToken);
    assert.equal(await adapter.resolveSession(localToken), null);
    assert.deepEqual(paths, ["/api/AiGateway/session", "/api/AiGateway/session/revoke"]);
  }
});

test("explicit UTC context cannot extend the issued AIS grant", async (t) => {
  const now = Date.now();
  let offset = 0;
  t.mock.method(Date, "now", () => now + offset);
  const issueExpiry = new Date(now + 1000).toISOString().replace(/Z$/, "4567Z");
  const issued = { ...ais, expiresAtUtc: issueExpiry };
  const { adapter } = fixture(async () => Response.json({ ...context, sessionExpiresAtUtc: issueExpiry }), 1000, issued);
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  await adapter.getMemberContext(session);
  offset = 1000;
  assert.equal(await adapter.resolveSession(localToken), null);
  await assert.rejects(adapter.getMemberContext(session), { code: "VERIFICATION_REQUIRED" });
});

test("a shorter Core context expiry bounds dispatch and release of protected facts", async (t) => {
  const now = Date.now();
  let offset = 0;
  let expiryOnResponse = 1400;
  let dispatches = 0;
  t.mock.method(Date, "now", () => now + offset);
  const issued = { ...ais, expiresAtUtc: new Date(now + 2000).toISOString() };
  const { adapter } = fixture(async (input) => {
    if (new URL(String(input)).pathname.endsWith("/context")) {
      offset = expiryOnResponse;
      return Response.json({ ...context, sessionExpiresAtUtc: new Date(now + 1500).toISOString() });
    }
    dispatches++;
    offset = 1500;
    return lookup("MRI", [item]);
  }, 1000, issued);
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  await assert.rejects(adapter.lookupServiceCoverage(session, "MRI"), { code: "VERIFICATION_REQUIRED" });
  assert.equal(dispatches, 1);
  expiryOnResponse = 1500;
  await assert.rejects(adapter.lookupServiceCoverage(session, "MRI"), { code: "VERIFICATION_REQUIRED" });
  assert.equal(dispatches, 1);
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

function contextExpiryError(reason: string) {
  return (error: unknown) => {
    assert.ok(error instanceof CoreReadError);
    assert.equal(error.code, "INVALID_CORE_RESPONSE");
    assert.equal(error.diagnostic?.step, "context");
    assert.equal(error.diagnostic?.upstreamStatus, 200);
    assert.equal(error.diagnostic?.reason, reason);
    return true;
  };
}

test("synthetic Core Web blocks protected reads for a context timestamp without a timezone", async (t) => {
  const { base, headers } = await web(t, async (input) => {
    const endpoint = new URL(String(input));
    if (endpoint.pathname.endsWith("/context")) {
      return Response.json({ ...context, sessionExpiresAtUtc: timezoneFreeContextExpiry });
    }
    assert.fail("Unauthorized service lookup after malformed context");
  });
  const member = await fetch(base + "/v1/member/context", { headers });
  assert.equal(member.status, 502);
  assert.deepEqual(await member.json(), { error: "INVALID_CORE_RESPONSE" });
  const chat = await fetch(base + "/v1/chat", { method: "POST", headers, body: '{"message":"MRI","locale":"en"}' });
  assert.equal(chat.status, 503);
  assert.equal((await chat.json()).code, "COVERAGE_UNAVAILABLE");
});

test("Core validates both explicit UTC forms and rejects malformed or mismatched context timestamps", async () => {
  let sessionExpiresAtUtc: unknown = aisExpires;
  const { adapter } = fixture(async () => Response.json({ ...context, sessionExpiresAtUtc }));
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  for (const explicitUtc of [aisExpires, aisExpires.replace(/Z$/, "+00:00")]) {
    sessionExpiresAtUtc = explicitUtc;
    assert.deepEqual(await adapter.getMemberContext(session), { individualRemainingAmount: 35500 });
  }
  for (const malformed of [undefined, null, 123, "2026-02-30T12:00:00.1234567Z", timezoneFreeContextExpiry]) {
    sessionExpiresAtUtc = malformed;
    await assert.rejects(adapter.getMemberContext(session), contextExpiryError("field:sessionExpiresAtUtc"));
  }
  sessionExpiresAtUtc = new Date(Date.parse(aisExpires) + 1001).toISOString();
  await assert.rejects(adapter.getMemberContext(session), contextExpiryError("expiry-mismatch"));
});

test("Web requires the OTP tenant and still verifies the AIS context tenant before reads", async (t) => {
  const deniedEvents: unknown[] = [];
  const deniedServer = createWebDemoServer(env(), undefined, {
    serviceAuth, reportDiagnostic: (event) => deniedEvents.push(event),
    transport: async (input) => String(input).endsWith("/request-otp")
      ? Response.json(otpResponse(verifiedCardNumber)) : Response.json(authResponse("Member", null))
  });
  deniedServer.listen(0, "127.0.0.1");
  t.after(() => deniedServer.close());
  await once(deniedServer, "listening");
  const deniedAddress = deniedServer.address();
  assert.ok(deniedAddress && typeof deniedAddress !== "string");
  const deniedBase = `http://127.0.0.1:${deniedAddress.port}`;
  const deniedChallenge = await (await authPost(deniedBase, "challenges", { cardNumber: verifiedCardNumber, mobileNumber })).json();
  const deniedVerify = await authPost(deniedBase, "challenges/" + deniedChallenge.challengeId + "/verify", { oneTimeCode: "123456" });
  assert.equal(deniedVerify.status, 401);
  assert.equal((deniedEvents[0] as { reason: string }).reason, "field:tenantCode");

  let trustedContext = false;
  const protectedCalls: string[] = [];
  const { base, headers } = await web(t, async (url) => {
    const endpoint = new URL(String(url));
    if (endpoint.pathname.endsWith("/context")) return Response.json({
      ...context, tierName: "Gold (Class A)", tenantCode: trustedContext ? tenantCode : "other-tenant"
    });
    protectedCalls.push(endpoint.pathname);
    return endpoint.pathname.endsWith("/check-coverage") ? Response.json(coverage) :
      lookup(endpoint.searchParams.get("query")!, [item]);
  });
  const chat = () => fetch(base + "/v1/chat", { method: "POST", headers, body: '{"message":"MRI","locale":"en"}' });
  const category = () => fetch(base + "/v1/member/coverage-estimate", { method: "POST", headers, body: JSON.stringify(estimate) });
  assert.equal((await chat()).status, 503);
  assert.equal((await category()).status, 502);
  assert.equal(protectedCalls.length, 0);
  trustedContext = true;
  assert.equal((await chat()).status, 200);
  assert.equal((await category()).status, 200);
  assert.equal(protectedCalls.length, 2);
});

test("Web chat retrieves Arabic and English services and refreshes the verified follow-up topic", async (t) => {
  const calls: string[] = [];
  const paths: string[] = [];
  const { base, headers } = await web(t, async (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).pathname.endsWith("/context")) return Response.json({ ...context, tierName: "Gold (Class A)" });
    const query = new URL(request.url).searchParams.get("query")!;
    assert.equal(request.method, "GET");
    assert.ok(new URL(request.url).pathname.endsWith("/services/coverage"));
    assert.equal(new URL(request.url).searchParams.has("estimatedCost"), false);
    calls.push(query);
    if (query === "CBC" || query === "صورة الدم الكاملة") {
      const serviceName = query === "CBC" ? "Complete blood count" : "صورة الدم الكاملة";
      return lookup(query, [{ ...item, serviceName, serviceCode: "CBC", copayPercent: 0,
        categorySubLimitRemainingAmount: query === "CBC" ? 1200 : 0 }]);
    }
    return lookup(query, [{ ...item, serviceName: "الرنين المغناطيسي", copayPercent: calls.length === 2 ? 20 : 10 }]);
  }, undefined, (path) => paths.push(path));
  async function chat(message: string) {
    const response = await fetch(base + "/v1/chat", { method: "POST", headers, body: JSON.stringify({ message }) });
    assert.equal(response.status, 200);
    return response.json();
  }
  const first = await chat("هل الرنين المغناطيسي مغطى؟");
  assert.equal(first.code, "COVERAGE_RESULT");
  assert.match(first.answer, /نسبة تحمل الخدمة 10%/);
  assert.match(first.answer, /موافقة مسبقة مطلوبة/);
  assert.match(first.answer, /مفيش حد فرعي منفصل للفئة دي/);
  const followUp = await chat("وطب نسبة التحمل كام؟");
  assert.match(followUp.answer, /نسبة تحمل الخدمة 20%/);
  const englishMri = await chat("Is MRI covered?");
  assert.equal(englishMri.code, "COVERAGE_RESULT");
  assert.match(englishMri.answer, /Prior approval is required/);
  const arabicCbc = await chat("هل صورة الدم الكاملة مغطاة؟");
  assert.equal(arabicCbc.code, "COVERAGE_RESULT");
  assert.match(arabicCbc.answer, /صورة الدم الكاملة.*نسبة تحمل الخدمة 0%/);
  assert.match(arabicCbc.answer, /الحد الفرعي المتبقي للفئة 0 جنيه مصري\./);
  const cbc = await chat("Is CBC covered?");
  assert.match(cbc.answer, /Complete blood count.*Service copay: 0%/);
  assert.match(cbc.answer, /Remaining category sublimit: 1,200 EGP\./);
  assert.doesNotMatch(cbc.answer, /private-policy|unreviewed|880/i);
  assert.deepEqual(calls, ["الرنين المغناطيسي", "MRI", "MRI", "صورة الدم الكاملة", "CBC"]);
  assert.equal(paths.filter((path) => path === "/api/AiGateway/session").length, 1);
  assert.equal((await fetch(base + "/v1/member-auth/logout", { method: "POST", headers })).status, 200);
  assert.equal(paths.at(-1), "/api/AiGateway/session/revoke");
  assert.equal((await fetch(base + "/v1/chat", { method: "POST", headers, body: '{"message":"CBC"}' })).status, 401);
});

test("Web chat resolves an explicit catalog code among broader matches and refreshes that code", async (t) => {
  const queries: string[] = [];
  const chosen = { ...item, serviceCode: "SCAN-HEAD", serviceName: "Head scan", copayPercent: 17 };
  const alternative = { ...item, serviceCode: "SCAN-OTHER", serviceName: "Other scan", copayPercent: 41 };
  const { base, headers } = await web(t, async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/context")) return Response.json(context);
    const query = url.searchParams.get("query")!;
    queries.push(query);
    return lookup(query, [alternative, { ...chosen, copayPercent: queries.length === 1 ? 17 : 23 }]);
  });
  for (const [message, expectedCopay] of [["scan-head", 17], ["What is the copay?", 23]] as const) {
    const response = await fetch(base + "/v1/chat", {
      method: "POST", headers, body: JSON.stringify({ message, locale: "en" })
    });
    assert.equal(response.status, 200);
    const reply = await response.json();
    assert.equal(reply.code, "COVERAGE_RESULT");
    assert.match(reply.answer, new RegExp(`Head scan.*Service copay: ${expectedCopay}%`));
    assert.doesNotMatch(reply.answer, /Other scan|41%/);
  }
  assert.deepEqual(queries, ["scan-head", "SCAN-HEAD"]);
});

test("Core rejects duplicate exact codes and validates a unique exact item", async () => {
  const alternative = { ...item, serviceCode: "SCAN-OTHER" };
  const chosen = { ...item, serviceCode: "SCAN-HEAD" };
  const { adapter } = fixture(async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/context")) return Response.json(context);
    const query = url.searchParams.get("query")!;
    return lookup(query, query === "SCAN-HEAD"
      ? [chosen, alternative, { ...chosen, serviceCode: "scan-head" }]
      : [alternative, { ...chosen, serviceCode: "SCAN-ARM", copayPercent: "10" }]);
  });
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  assert.deepEqual(await adapter.lookupServiceCoverage(session, "SCAN-HEAD"), { kind: "ambiguous", services: [] });
  await assert.rejects(adapter.lookupServiceCoverage(session, "SCAN-ARM"), (error: unknown) => {
    assert.ok(error instanceof CoreReadError);
    assert.equal(error.code, "INVALID_CORE_RESPONSE");
    assert.equal(error.diagnostic?.step, "service-lookup");
    assert.equal(error.diagnostic?.upstreamStatus, 200);
    assert.equal(error.diagnostic?.reason, "field:copayPercent");
    return true;
  });
});

test("Web presents catalog choices, rejects stale buttons and re-reads a numbered or named selection", async (t) => {
  const queries: string[] = [];
  const head = { ...item, serviceCode: "SCAN-HEAD", serviceName: "Head scan" };
  const knee = { ...item, serviceCode: "SCAN-KNEE", serviceName: "تصوير الركبة", copayPercent: 27 };
  const { base, headers } = await web(t, async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/context")) return Response.json(context);
    const query = url.searchParams.get("query")!;
    queries.push(query);
    if (query === "unknown procedure") return lookup(query, []);
    if (query === "SCAN-KNEE") return lookup(query, [head, knee]);
    if (query === "SCAN-HEAD") return lookup(query, [knee, head]);
    return lookup(query, [head, { ...knee, copayPercent: "coverage must be fetched again" }]);
  });
  const chat = async (message: string, choiceSetId?: string) => {
    const response = await fetch(base + "/v1/chat", {
      method: "POST", headers, body: JSON.stringify({ message, choiceSetId })
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const first = await chat("Is MRI covered?");
  assert.equal(first.code, "SERVICE_CHOICES");
  assert.deepEqual(first.choices.services, [
    { serviceCode: "SCAN-HEAD", serviceName: "Head scan" },
    { serviceCode: "SCAN-KNEE", serviceName: "تصوير الركبة" }
  ]);
  assert.equal((await chat("option 9")).choices.id, first.choices.id);
  assert.equal((await chat("What is the copay?")).choices.id, first.choices.id);
  const second = await chat("هل تحليل صورة الدم الكاملة مغطى؟");
  assert.notEqual(second.choices.id, first.choices.id);
  assert.equal((await chat("1", first.choices.id)).code, "SERVICE_SELECTION_EXPIRED");
  assert.match((await chat("الخيار رقم ٢")).answer, /تصوير الركبة.*27%/);
  assert.match((await chat("هل لازم موافقة مسبقة؟")).answer, /موافقة مسبقة مطلوبة/);
  assert.equal((await chat("2", second.choices.id)).code, "SERVICE_SELECTION_EXPIRED");
  await chat("MRI");
  assert.match((await chat("I want Head scan")).answer, /^Head scan:/);
  const button = await chat("MRI");
  assert.match((await chat("1", button.choices.id)).answer, /^Head scan:/);
  await chat("MRI");
  assert.equal((await chat("unknown procedure")).code, "SERVICE_NOT_FOUND");
  assert.equal((await chat("1")).code, "SERVICE_SELECTION_EXPIRED");
  assert.deepEqual(queries, [
    "MRI", "تحليل صورة الدم الكاملة", "SCAN-KNEE", "SCAN-KNEE", "MRI", "SCAN-HEAD",
    "MRI", "SCAN-HEAD", "MRI", "unknown procedure"
  ]);
});

test("pending choices are session-bound and expire before the underlying verified session", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const expiresAt = now + 240_000;
  const issued = { ...ais, expiresAtUtc: new Date(expiresAt).toISOString() };
  const auth = new SyntheticCoreMemberAuth({
    localToken, verifiedCardNumber, tenantCode, memberKey: "synthetic-member", tenantKey: tenantCode, expiresAt
  }, () => now);
  let lookups = 0;
  const adapter = new CoreGatewayAdapter({ origin: coreOrigin, auth, serviceAuth, transport: gatewayTransport(async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/context")) return Response.json({ ...context, sessionExpiresAtUtc: issued.expiresAtUtc });
    lookups++;
    return lookup(url.searchParams.get("query")!, [item, { ...item, serviceCode: "OTHER", serviceName: "Other scan" }]);
  }, issued) });
  const session = await adapter.resolveSession(localToken);
  assert.ok(session);
  const conversation = new CoreCoverageConversation(adapter);
  const pending = await conversation.answer(session, localToken, "Generic scan", "en");
  assert.ok(pending.choices);
  const otherSession = { ...session, memberKey: "other-member", tenantKey: "other-tenant" };
  const crossSession = await conversation.answer(otherSession, "other-token", "1", "en", undefined, pending.choices.id);
  assert.equal(crossSession.status, 401);
  assert.equal(crossSession.code, "VERIFICATION_REQUIRED");
  now += 120_001;
  assert.equal(await adapter.resolveSession(localToken), session);
  assert.equal((await conversation.answer(session, localToken, "option 1", "en")).code, "SERVICE_SELECTION_EXPIRED");
  assert.equal(lookups, 1);
});

test("Web accepts the exact displayed catalog label and code as typed selections", async (t) => {
  const queries: string[] = [];
  const rows = [
    { ...item, serviceCode: "SCAN123", serviceName: "Contrast scan!" },
    { ...item, serviceCode: "OTHER", serviceName: "Other scan" }
  ];
  const { base, headers } = await web(t, async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/context")) return Response.json(context);
    const query = url.searchParams.get("query")!;
    queries.push(query);
    return lookup(query, rows);
  });
  const chat = async (message: string) => (await fetch(base + "/v1/chat", {
    method: "POST", headers, body: JSON.stringify({ message })
  })).json();
  for (const selection of ["SCAN123", "Contrast scan!"]) {
    assert.equal((await chat("Generic scan")).code, "SERVICE_CHOICES");
    assert.equal((await chat(selection)).code, "COVERAGE_RESULT");
  }
  assert.equal((await chat("SCAN123")).code, "PRIVATE_INPUT");
  assert.deepEqual(queries, ["Generic scan", "SCAN123", "Generic scan", "SCAN123"]);
});

test("catalog choices are capped and duplicated names require a number or code", async (t) => {
  const rows = Array.from({ length: 8 }, (_, index) => ({
    ...item, serviceCode: "SCAN-" + index, serviceName: index < 2 ? "Same scan name" : "Scan variant " + index
  }));
  const queries: string[] = [];
  const { base, headers } = await web(t, async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/context")) return Response.json(context);
    const query = url.searchParams.get("query")!;
    queries.push(query);
    return lookup(query, rows);
  });
  const chat = async (message: string) => (await fetch(base + "/v1/chat", {
    method: "POST", headers, body: JSON.stringify({ message })
  })).json();
  const list = await chat("Generic scan");
  assert.equal(list.code, "SERVICE_CHOICES");
  assert.equal(list.choices.services.length, 6);
  assert.equal(list.choices.hasMore, true);
  assert.equal((await chat("I want Same scan name")).choices.id, list.choices.id);
  assert.equal((await chat("7")).choices.id, list.choices.id);
  assert.equal((await chat("2")).code, "COVERAGE_RESULT");
  assert.deepEqual(queries, ["Generic scan", "SCAN-1"]);
});

test("ambiguous, unsupported and invalid service replies fail closed", async (t) => {
  const queries: string[] = [];
  const { base, headers } = await web(t, async (input) => {
    if (new URL(String(input)).pathname.endsWith("/context")) return Response.json({ ...context, tierName: "Silver (Class B)" });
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
  assert.equal((await chat({ message: "Dental Scaling" })).body.code, "SERVICE_CHOICES");
  assert.equal((await chat({ message: "unknown procedure" })).body.code, "SERVICE_NOT_FOUND");
  assert.equal((await chat({ message: "CBC" })).body.code, "COVERAGE_UNAVAILABLE");
  assert.deepEqual(queries, ["Dental Scaling", "unknown procedure", "CBC"]);
});

test("chat reports safe redacted step diagnostics for staff-login, AIS, context and lookup failures without mock fallback", async (t) => {
  const cases = [
    {
      name: "staff-login HTTP 429",
      expectedStep: "staff-login",
      expectedCode: "CORE_AUTH_UNAVAILABLE",
      expectedStatus: 429,
      expectedReason: "rate-limited",
      transport: async (input: RequestInfo | URL) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/request-otp")) return Response.json(otpResponse(verifiedCardNumber));
        if (path.endsWith("/verify-otp")) return Response.json(authResponse("Member", tenantCode));
        if (path.endsWith("/staff-login")) return new Response("secret rate limit detail", { status: 429 });
        return assert.fail("must not reach gateway");
      }
    },
    {
      name: "staff-login invalid subjectId",
      expectedStep: "staff-login",
      expectedCode: "CORE_AUTH_UNAVAILABLE",
      expectedStatus: 200,
      expectedReason: "field:subjectId",
      transport: async (input: RequestInfo | URL) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/request-otp")) return Response.json(otpResponse(verifiedCardNumber));
        if (path.endsWith("/verify-otp")) return Response.json(authResponse("Member", tenantCode));
        if (path.endsWith("/staff-login")) return Response.json({ ...authResponse("AiOrchestrator"), subjectId: 1 });
        return assert.fail("must not reach gateway");
      }
    },
    {
      name: "AIS clock skew",
      expectedStep: "ais-issue",
      expectedCode: "INVALID_CORE_RESPONSE",
      expectedStatus: 200,
      expectedReason: "clock-skew",
      transport: async (input: RequestInfo | URL) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/request-otp")) return Response.json(otpResponse(verifiedCardNumber));
        if (path.endsWith("/verify-otp")) return Response.json(authResponse("Member", tenantCode));
        if (path.endsWith("/staff-login")) return Response.json(authResponse("AiOrchestrator"));
        return Response.json({ ...ais, expiresAtUtc: new Date(Date.now() + 10 * 60_000).toISOString() });
      }
    },
    {
      name: "context expiry drift > 1s",
      expectedStep: "context",
      expectedCode: "INVALID_CORE_RESPONSE",
      expectedStatus: 200,
      expectedReason: "expiry-mismatch",
      transport: async (input: RequestInfo | URL) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/request-otp")) return Response.json(otpResponse(verifiedCardNumber));
        if (path.endsWith("/verify-otp")) return Response.json(authResponse("Member", tenantCode));
        if (path.endsWith("/staff-login")) return Response.json(authResponse("AiOrchestrator"));
        if (path.endsWith("/session")) return Response.json(ais);
        return Response.json({ ...context, sessionExpiresAtUtc: new Date(Date.parse(aisExpires) + 5000).toISOString() });
      }
    },
    {
      name: "service-lookup echo mismatch",
      expectedStep: "service-lookup",
      expectedCode: "INVALID_CORE_RESPONSE",
      expectedStatus: 200,
      expectedReason: "echo-mismatch",
      transport: async (input: RequestInfo | URL) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/request-otp")) return Response.json(otpResponse(verifiedCardNumber));
        if (path.endsWith("/verify-otp")) return Response.json(authResponse("Member", tenantCode));
        if (path.endsWith("/staff-login")) return Response.json(authResponse("AiOrchestrator"));
        if (path.endsWith("/session")) return Response.json(ais);
        if (path.endsWith("/context")) return Response.json(context);
        return lookup("OTHER", [item]);
      }
    }
  ];

  for (const scenario of cases) {
    const reports: unknown[] = [];
    const diagnostics: Array<{
      operation: string; step: string; code: string; upstreamStatus: number | null; elapsedMs: number; reason: string;
    }> = [];
    const server = createWebDemoServer(env(), () => { throw new Error("provider must never run"); }, {
      transport: scenario.transport,
      report: (event) => reports.push(event),
      reportDiagnostic: (event) => diagnostics.push(event)
    });
    server.listen(0, "127.0.0.1");
    t.after(() => server.close());
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = "http://127.0.0.1:" + address.port;
    const token = await verifyThroughWeb(base, verifiedCardNumber, mobileNumber);
    const reply = await fetch(base + "/v1/chat", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: '{"message":"MRI","locale":"en"}'
    });
    assert.equal(reply.status, 503, scenario.name);
    const body = await reply.json();
    assert.equal(body.code, "COVERAGE_UNAVAILABLE", scenario.name);
    assert.doesNotMatch(JSON.stringify(body), /20%|5,000|staff|secret|AIS-/i);
    assert.deepEqual(reports, [{ operation: "chat", code: scenario.expectedCode }], scenario.name);
    assert.equal(diagnostics.length, 1, scenario.name);
    assert.equal(diagnostics[0].operation, "chat", scenario.name);
    assert.equal(diagnostics[0].step, scenario.expectedStep, scenario.name);
    assert.equal(diagnostics[0].code, scenario.expectedCode, scenario.name);
    assert.equal(diagnostics[0].upstreamStatus, scenario.expectedStatus, scenario.name);
    assert.equal(diagnostics[0].reason, scenario.expectedReason, scenario.name);
    assert.equal(typeof diagnostics[0].elapsedMs, "number", scenario.name);
    assert.ok(diagnostics[0].elapsedMs >= 0, scenario.name);
    assert.doesNotMatch(JSON.stringify(diagnostics[0]), new RegExp(`${jwt}|${memberToken}|synthetic-password|secret rate limit`, "i"));
  }
});

test("Core adapter tolerates sub-second context expiry rounding and case-normalized lookup query", async (t) => {
  const issuedMs = Date.now() + 240_000;
  const subSecondIssued = new Date(issuedMs - (issuedMs % 1000) + 450).toISOString();
  const truncatedContext = new Date(issuedMs - (issuedMs % 1000)).toISOString();
  const server = createWebDemoServer(env(), undefined, {
    serviceAuth,
    transport: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/request-otp")) return Response.json(otpResponse(verifiedCardNumber));
      if (url.pathname.endsWith("/verify-otp")) return Response.json(authResponse("Member", tenantCode));
      if (url.pathname.endsWith("/session")) return Response.json({ ...ais, expiresAtUtc: subSecondIssued });
      if (url.pathname.endsWith("/context")) return Response.json({ ...context, sessionExpiresAtUtc: truncatedContext });
      return lookup("mri", [{ ...item, isCoveredByPolicy: false, indicativeNetworkPriceEgp: 1200 }]);
    }
  });
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port;
  const token = await verifyThroughWeb(base, verifiedCardNumber, mobileNumber);
  const reply = await fetch(base + "/v1/chat", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: '{"message":"MRI","locale":"en"}'
  });
  assert.equal(reply.status, 200);
  const json = await reply.json();
  assert.equal(json.code, "COVERAGE_RESULT");
  assert.match(json.answer, /Not covered according to the policy lookup\./);

  const covered = await fetch(base + "/v1/chat", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: '{"message":"MRI","locale":"en"}'
  });
  assert.equal(covered.status, 200);
});

test("Core LAN HTTP requires explicit opt-in, disabled OTP preview ignores devOtpPreview, and concurrent chat returns CHAT_BUSY", async (t) => {
  assert.throws(
    () => createWebDemoServer({ ...env(), TPA_CORE_ORIGIN: "http://10.0.0.5:5000" }, undefined, { serviceAuth }),
    /CORE_MODE_REJECTED/
  );
  assert.doesNotThrow(
    () => createWebDemoServer({ ...env(), TPA_CORE_ORIGIN: "http://10.0.0.5:5000", TPA_CORE_ALLOW_LAN_HTTP: "true" }, undefined, { serviceAuth })
  );
  assert.doesNotThrow(
    () => createWebDemoServer({ ...env(), TPA_CORE_ORIGIN: "https://10.0.0.5:5443" }, undefined, { serviceAuth })
  );

  let previews = 0;
  const startedLookup = Promise.withResolvers<void>();
  const releaseLookup = Promise.withResolvers<Response>();
  const server = createWebDemoServer(env(), undefined, {
    serviceAuth,
    deliverOperatorOtp: () => { previews++; },
    transport: async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/request-otp")) return Response.json(otpResponse(verifiedCardNumber));
      if (path.endsWith("/verify-otp")) return Response.json(authResponse("Member", tenantCode));
      if (path.endsWith("/session")) return Response.json(ais);
      if (path.endsWith("/context")) return Response.json(context);
      startedLookup.resolve();
      return releaseLookup.promise;
    }
  });
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port;
  const health = await (await fetch(base + "/health")).json();
  assert.deepEqual(health, { status: "ok", mode: "core-synthetic-dev", productionReady: false });

  const token = await verifyThroughWeb(base, verifiedCardNumber, mobileNumber);
  assert.equal(previews, 0);

  const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
  const firstChat = fetch(base + "/v1/chat", { method: "POST", headers, body: '{"message":"MRI","locale":"en"}' });
  await startedLookup.promise;
  const busyChat = await fetch(base + "/v1/chat", { method: "POST", headers, body: '{"message":"CBC","locale":"en"}' });
  assert.equal(busyChat.status, 409);
  assert.equal((await busyChat.json()).code, "CHAT_BUSY");
  releaseLookup.resolve(lookup("MRI", [{ ...item, indicativeNetworkPriceEgp: 2400 }]));
  const firstReply = await (await firstChat).json();
  assert.equal(firstReply.code, "COVERAGE_RESULT");
  assert.match(firstReply.answer, /Indicative network price: 2,400 EGP/);
});
