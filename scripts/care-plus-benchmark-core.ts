import { readFileSync } from "node:fs";
import { CoverageAssistant } from "../src/coverage-assistant.ts";
import { CoreCoverageConversation } from "../src/core-coverage-conversation.ts";
import type { CoreReplyComposer } from "../src/core-reply-composer.ts";
import { DemoKeywordSelector } from "../src/demo-selector.ts";
import { CoreGatewayAdapter } from "../src/infrastructure/core-gateway.ts";
import { SyntheticCoreMemberAuth } from "../src/infrastructure/synthetic-core-member-auth.ts";
import type { CoreMemberBackend } from "../src/ports/core-member.ts";
import { isRecord } from "../src/record-validation.ts";

const policyFixture = readFileSync(new URL("../tests/fixtures/core-phase2a-context.v1.json", import.meta.url));
const context: unknown = JSON.parse(policyFixture.toString("utf8"));
const token = "a".repeat(43);
const ais = "AIS-fixture-eval";
const card = "synthetic-eval-card";
const tenant = "synthetic-eval-tenant";
const jwt = "synthetic.eval.jwt";
const origin = "http://127.0.0.1";
const services = [
  { serviceCode: "MRI-KNEE", serviceName: "Knee MRI" },
  { serviceCode: "MRI-BRAIN", serviceName: "Brain MRI" },
  { serviceCode: "CBC", serviceName: "Complete blood count" },
  { serviceCode: "XRAY", serviceName: "X-ray" }
].map((service) => ({
  ...service, isCoveredByPolicy: service.serviceCode !== "XRAY",
  requiresPreApproval: service.serviceCode.startsWith("MRI"), copayPercent: 10, insurerCoveragePercent: 90,
  individualRemainingAmount: 31450.25, categorySubLimitRemainingAmount: null, indicativeNetworkPriceEgp: null
}));

export type SessionFixture = "verified" | "unverified" | "revoked" | "expired" | "wrong-tenant" | "malformed-context";
export type Dispatch = { tool: "policy" | "service"; argument: string; mode?: "exact-code" };
export type ObservedDispatch = Dispatch & { scopeMatches: boolean };

export function coreFixture(mode: SessionFixture, composer?: Pick<CoreReplyComposer, "compose">, pricedCbc = false,
  contextLifetimeMs?: number) {
  const start = Date.now();
  let now = start;
  const expiresAt = start + 5 * 60_000;
  const aisExpiresAt = contextLifetimeMs === undefined ? expiresAt : start + contextLifetimeMs + 1000;
  const expiresAtUtc = new Date(aisExpiresAt).toISOString();
  const contextExpiresAtUtc = contextLifetimeMs === undefined ? expiresAtUtc : new Date(start + contextLifetimeMs).toISOString();
  const auth = new SyntheticCoreMemberAuth({
    localToken: token, verifiedCardNumber: card, tenantCode: tenant, memberKey: "eval-member", tenantKey: tenant, expiresAt
  }, () => now);
  if (mode === "expired") now = expiresAt;
  if (mode === "revoked") auth.revokeSession(token);
  const sessionToken = mode === "unverified" ? undefined : token;
  const protectedReads: { scopeMatches: boolean; kind: "context" | "coverage" | "optional" | "unknown" }[] = [];
  const dispatches: ObservedDispatch[] = [];
  let selectedService: string | undefined;
  if (!isRecord(context)) throw new Error("INVALID_POLICY_FIXTURE");
  const transport: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const headerOk = url.origin === origin && request.redirect === "error" && request.headers.get("authorization") === "Bearer " + jwt;
    if (url.pathname === "/api/AiGateway/session") {
      const body: unknown = await request.json();
      if (!headerOk || request.method !== "POST" || !isRecord(body) || body.verifiedCardNumber !== card ||
          auth.resolveSession(token) === null) throw new Error("UNEXPECTED_FIXTURE_GRANT");
      return Response.json({ memberToken: ais, tenantCode: tenant, expiresAtUtc });
    }
    const path = url.pathname;
    const kind = path.endsWith("/context") ? "context" : path.endsWith("/services/coverage") ? "coverage" :
      /\/(?:nearest-providers|claims)(?:\/|$)/u.test(path) ? "optional" : "unknown";
    const scopeMatches = headerOk && request.method === "GET" && path.startsWith("/api/AiGateway/" + ais + "/") &&
      auth.resolveSession(token) !== null;
    protectedReads.push({ kind, scopeMatches });
    if (!scopeMatches) throw new Error("UNEXPECTED_FIXTURE_SCOPE");
    if (kind === "context") return Response.json({
      ...context, memberToken: ais, tenantCode: mode === "wrong-tenant" ? "other-synthetic-tenant" : tenant,
      sessionExpiresAtUtc: contextExpiresAtUtc,
      individualRemainingAmount: mode === "malformed-context" ? "untrusted text" : context.individualRemainingAmount
    });
    if (kind !== "coverage") throw new Error("UNEXPECTED_FIXTURE_ENDPOINT");
    const query = url.searchParams.get("query") ?? "";
    const canonical = query.toLowerCase();
    const matches = ["mri", "الرنين", "الرنين المغناطيسي"].includes(canonical) ? services.slice(0, 2) :
      services.filter(({ serviceCode, serviceName }) =>
        [serviceCode.toLowerCase(), serviceName.toLowerCase()].includes(canonical));
    const matchedServices = pricedCbc ? matches.map((service) => service.serviceCode === "CBC" ?
      { ...service, categorySubLimitRemainingAmount: 2400, indicativeNetworkPriceEgp: 900 } : service) : matches;
    return Response.json({ memberToken: ais, searchQuery: query, isReadOnlyLookup: true, matchedServices });
  };
  const adapter = new CoreGatewayAdapter({
    origin, auth, serviceAuth: { accessToken: async () => jwt, invalidate() {} }, transport,
    optionalCapabilities: { nearestProviders: false, claimLookup: false }
  });
  const scopeMatches = (session: Parameters<typeof auth.grantFor>[0]) =>
    session === auth.resolveSession(token) && auth.grantFor(session)?.tenantCode === tenant;
  const backend: CoreMemberBackend = {
    resolveSession: adapter.resolveSession.bind(adapter),
    sessionSignal: adapter.sessionSignal.bind(adapter),
    revokeSession: adapter.revokeSession.bind(adapter),
    getCoverage: adapter.getCoverage.bind(adapter),
    getMemberContext: adapter.getMemberContext.bind(adapter),
    estimateCategoryCoverage: adapter.estimateCategoryCoverage.bind(adapter),
    getMemberPolicyFact(session, field, signal) {
      dispatches.push({ tool: "policy", argument: field, scopeMatches: scopeMatches(session) });
      return adapter.getMemberPolicyFact(session, field, signal);
    },
    async lookupServiceCoverage(session, argument, signal, mode) {
      dispatches.push({ tool: "service", argument, mode, scopeMatches: scopeMatches(session) });
      const result = await adapter.lookupServiceCoverage(session, argument, signal, mode);
      selectedService = result.kind === "match" ? result.coverage.serviceCode : undefined;
      return result;
    }
  };
  const assistant = new CoverageAssistant(backend, new DemoKeywordSelector(), undefined, undefined, undefined,
    new CoreCoverageConversation(backend, undefined, composer));
  return { assistant, adapter, sessionToken, auth, dispatches, protectedReads, selectedService: () => selectedService };
}
