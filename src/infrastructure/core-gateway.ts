import type { Coverage, ServiceCode, VerifiedSession } from "../contracts.ts";
import {
  CoreReadError, isBenefitCategory, MEMBER_STATUSES, parseCategoryEstimate, type CategoryEstimate, type CategoryEstimateRequest, type CoreDiagnosticStep,
  type CoreMemberAuth, type CoreMemberBackend, type CoreMemberGrant, type CoreServiceAuth, type MemberContext,
  type MemberPolicyFacts, type MemberPolicyField, type MemberSubLimit, type CatalogService, type ServiceCoverage, type ServiceLookup
} from "../ports/core-member.ts";
import { isRecord } from "../record-validation.ts";
import { awaitCore, coreDeadline, coreOrigin, parseCoreUtc, requestCore } from "./core-http.ts";
import { CLAIM_STATUSES, PROVIDER_TYPES, type ClaimStatus, type CoreOptionalCapabilities, type CoreOptionalReads,
  type NearbyProvider, type ProviderType } from "../ports/core-optional-reads.ts";

const AIS_TTL_MINUTES = 5;
export const CORE_SERVICE_CODE = /^[A-Za-z0-9_-]{1,64}$/;
type AisSession = Readonly<{ token: string; expiresAt: number }>;
type IssuedAis = Readonly<{ token: string; expiresAt?: number }>;
type AisSlot = { pending: Promise<AisSession>; waiters: Set<() => void>; issued?: IssuedAis; issuanceUnconfirmed?: boolean;
  contextExpiresAt?: number };

function invalidResponse(step: CoreDiagnosticStep, reason: string, elapsedMs?: number, upstreamStatus: number | null = 200): CoreReadError {
  return new CoreReadError("INVALID_CORE_RESPONSE", { step, upstreamStatus, elapsedMs, reason });
}

function record(value: unknown, step: CoreDiagnosticStep, elapsedMs?: number): Record<string, unknown> {
  if (!isRecord(value)) throw invalidResponse(step, "not-object", elapsedMs);
  return value;
}

function amount(value: unknown, max: number, step: CoreDiagnosticStep, reason: string, elapsedMs?: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max) {
    throw invalidResponse(step, reason, elapsedMs);
  }
  return value;
}

function nullableAmount(value: unknown, step: CoreDiagnosticStep, reason: string, elapsedMs?: number): number | null {
  return value === null ? null : amount(value, Number.MAX_VALUE, step, reason, elapsedMs);
}

function flag(value: unknown, step: CoreDiagnosticStep, reason: string, elapsedMs?: number): boolean {
  if (typeof value !== "boolean") throw invalidResponse(step, reason, elapsedMs);
  return value;
}

function date(value: unknown, step: CoreDiagnosticStep, reason: string, elapsedMs?: number): number {
  const timestamp = parseCoreUtc(value);
  if (!Number.isFinite(timestamp)) throw invalidResponse(step, reason, elapsedMs);
  return timestamp;
}

function scopedContext(value: unknown, ais: AisSession, expectedTenant: string, elapsedMs: number) {
  const context = record(value, "context", elapsedMs);
  if (context.memberToken !== ais.token) throw invalidResponse("context", "token-mismatch", elapsedMs);
  if (context.tenantCode !== expectedTenant) throw invalidResponse("context", "tenant-mismatch", elapsedMs);
  const contextExpiry = date(context.sessionExpiresAtUtc, "context", "field:sessionExpiresAtUtc", elapsedMs);
  if (Math.abs(contextExpiry - ais.expiresAt) > 1000) throw invalidResponse("context", "expiry-mismatch", elapsedMs);
  return { context, expiresAt: contextExpiry };
}

function individualBalance(value: unknown, elapsedMs: number): number {
  return amount(value, Number.MAX_VALUE, "context", "field:individualRemainingAmount", elapsedMs);
}

function contextText(value: unknown, field: string, elapsedMs: number, maxLength = 120): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength || /[\p{Cc}\p{Cf}]/u.test(value)) {
    throw invalidResponse("context", "field:" + field, elapsedMs);
  }
  return value.trim();
}

function memberSubLimits(value: unknown, elapsedMs: number): readonly MemberSubLimit[] {
  if (!Array.isArray(value)) throw invalidResponse("context", "field:subLimits", elapsedMs);
  const categories = new Set<MemberSubLimit["category"]>();
  return value.map((row) => {
    const item = record(row, "context", elapsedMs);
    const { category } = item;
    if (!isBenefitCategory(category) || categories.has(category)) {
      throw invalidResponse("context", "field:subLimits.category", elapsedMs);
    }
    categories.add(category);
    amount(item.copayPercent, 100, "context", "field:subLimits.copayPercent", elapsedMs);
    return {
      category,
      subLimitAmount: amount(item.subLimitAmount, Number.MAX_VALUE, "context", "field:subLimits.subLimitAmount", elapsedMs),
      usedAmount: amount(item.usedAmount, Number.MAX_VALUE, "context", "field:subLimits.usedAmount", elapsedMs),
      remainingAmount: amount(item.remainingAmount, Number.MAX_VALUE, "context", "field:subLimits.remainingAmount", elapsedMs),
      isExcluded: flag(item.isExcluded, "context", "field:subLimits.isExcluded", elapsedMs)
    };
  });
}

const memberPolicyParsers: { [F in MemberPolicyField]: (value: unknown, elapsedMs: number) => MemberPolicyFacts[F] } = {
  status: (value, elapsedMs) => {
    const status = MEMBER_STATUSES.find((candidate) => candidate === value);
    if (!status) throw invalidResponse("context", "field:status", elapsedMs);
    return status;
  },
  policyNumber: (value, elapsedMs) => contextText(value, "policyNumber", elapsedMs),
  tierName: (value, elapsedMs) => contextText(value, "tierName", elapsedMs),
  networkName: (value, elapsedMs) => contextText(value, "networkName", elapsedMs),
  individualAnnualLimit: (value, elapsedMs) => amount(value, Number.MAX_VALUE, "context", "field:individualAnnualLimit", elapsedMs),
  individualRemainingAmount: individualBalance,
  defaultCopayPercent: (value, elapsedMs) => amount(value, 100, "context", "field:defaultCopayPercent", elapsedMs),
  subLimits: memberSubLimits,
  policyExclusions: (value, elapsedMs) => {
    if (!Array.isArray(value)) throw invalidResponse("context", "field:policyExclusions", elapsedMs);
    return value.map((item) => contextText(item, "policyExclusions.item", elapsedMs, 240));
  }
};

function catalogService(value: unknown, elapsedMs: number): CatalogService {
  const step: CoreDiagnosticStep = "service-lookup";
  const item = record(value, step, elapsedMs);
  if (typeof item.serviceCode !== "string" || !CORE_SERVICE_CODE.test(item.serviceCode)) {
    throw invalidResponse(step, "field:serviceCode", elapsedMs);
  }
  if (typeof item.serviceName !== "string" || !item.serviceName.trim() || item.serviceName.length > 120 ||
      /[\p{Cc}\p{Cf}]/u.test(item.serviceName)) {
    throw invalidResponse(step, "field:serviceName", elapsedMs);
  }
  return { serviceCode: item.serviceCode, serviceName: item.serviceName };
}

function serviceCoverage(value: unknown, elapsedMs: number): ServiceCoverage {
  const step = "service-lookup";
  const service = catalogService(value, elapsedMs);
  const item = record(value, step, elapsedMs);
  return {
    ...service,
    isCoveredByPolicy: flag(item.isCoveredByPolicy, step, "field:isCoveredByPolicy", elapsedMs),
    requiresPreApproval: flag(item.requiresPreApproval, step, "field:requiresPreApproval", elapsedMs),
    copayPercent: amount(item.copayPercent, 100, step, "field:copayPercent", elapsedMs),
    insurerCoveragePercent: amount(item.insurerCoveragePercent, 100, step, "field:insurerCoveragePercent", elapsedMs),
    individualRemainingAmount: amount(item.individualRemainingAmount, Number.MAX_VALUE, step, "field:individualRemainingAmount", elapsedMs),
    categorySubLimitRemainingAmount: nullableAmount(item.categorySubLimitRemainingAmount, step, "field:categorySubLimitRemainingAmount", elapsedMs),
    indicativeNetworkPriceEgp: nullableAmount(item.indicativeNetworkPriceEgp, step, "field:indicativeNetworkPriceEgp", elapsedMs)
  };
}

function coordinate(value: unknown, limit: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= limit;
}

function providerQuery(value: unknown): { params: URLSearchParams; type: ProviderType | undefined } {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== "lat" && key !== "lng" && key !== "type") ||
      !Object.hasOwn(value, "lat") || !Object.hasOwn(value, "lng") || !coordinate(value.lat, 90) || !coordinate(value.lng, 180)) {
    throw new CoreReadError("INVALID_PROVIDER_QUERY");
  }
  const params = new URLSearchParams({ lat: String(value.lat), lng: String(value.lng) });
  const type = PROVIDER_TYPES.find((candidate) => candidate === value.type);
  if (value.type !== undefined && type === undefined) throw new CoreReadError("INVALID_PROVIDER_QUERY");
  if (type !== undefined) params.set("type", type);
  return { params, type };
}

function nearbyProviders(value: unknown, requestedType: ProviderType | undefined, elapsedMs: number): readonly NearbyProvider[] {
  const step = "nearest-providers";
  if (!Array.isArray(value)) throw invalidResponse(step, "not-array", elapsedMs);
  const label = (input: unknown, field: string) => {
    if (input === null) return null;
    if (typeof input !== "string" || !input.trim() || input.length > 160 || /[\p{Cc}\p{Cf}]/u.test(input)) {
      throw invalidResponse(step, "field:" + field, elapsedMs);
    }
    return input.trim();
  };
  return value.map((value: unknown) => {
    const item = record(value, step, elapsedMs);
    if (item.isInMemberNetwork !== true) throw invalidResponse(step, "network-mismatch", elapsedMs);
    const type = item.type === null ? null : PROVIDER_TYPES.find((candidate) => candidate === item.type);
    if (type === undefined || (requestedType !== undefined && type !== requestedType)) {
      throw invalidResponse(step, "field:type", elapsedMs);
    }
    return {
      code: label(item.code, "code"), name: label(item.name, "name"), nameAr: label(item.nameAr, "nameAr"), type,
      distanceKm: amount(item.distanceKm, Number.MAX_VALUE, step, "field:distanceKm", elapsedMs)
    };
  });
}

function claimStatus(value: unknown, number: string, memberToken: string, elapsedMs: number): ClaimStatus {
  const step = "claim-lookup";
  const item = record(value, step, elapsedMs);
  if (item.memberToken !== memberToken) throw invalidResponse(step, "token-mismatch", elapsedMs);
  if (item.claimNumber !== number) throw invalidResponse(step, "claim-mismatch", elapsedMs);
  const status = item.status === null ? null : CLAIM_STATUSES.find((candidate) => candidate === item.status);
  if (status === undefined) throw invalidResponse(step, "field:status", elapsedMs);
  return {
    claimNumber: number, status,
    claimedAmount: amount(item.claimedAmount, Number.MAX_VALUE, step, "field:claimedAmount", elapsedMs),
    approvedInsurerAmount: nullableAmount(item.approvedInsurerAmount, step, "field:approvedInsurerAmount", elapsedMs),
    memberCopayAmount: nullableAmount(item.memberCopayAmount, step, "field:memberCopayAmount", elapsedMs),
    createdAtUtc: new Date(date(item.createdAtUtc, step, "field:createdAtUtc", elapsedMs)).toISOString(),
    reviewedAtUtc: item.reviewedAtUtc === null ? null : new Date(date(item.reviewedAtUtc, step, "field:reviewedAtUtc", elapsedMs)).toISOString()
  };
}

export class CoreGatewayAdapter implements CoreMemberBackend, CoreOptionalReads {
  readonly #origin: string;
  readonly #auth: CoreMemberAuth;
  readonly #serviceAuth: CoreServiceAuth;
  readonly #transport: typeof fetch;
  readonly #timeoutMs: number;
  readonly #nearestProvidersEnabled: boolean;
  readonly #claimLookupEnabled: boolean;
  readonly #sessions = new WeakMap<VerifiedSession, AisSlot>();
  readonly #revocations = new WeakMap<VerifiedSession, Promise<void>>();

  constructor({ origin, auth, serviceAuth, transport = fetch, timeoutMs = 5000, optionalCapabilities }: {
    origin: string; auth: CoreMemberAuth; serviceAuth: CoreServiceAuth; transport?: typeof fetch; timeoutMs?: number;
    optionalCapabilities?: CoreOptionalCapabilities;
  }) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) throw new Error("CORE_CONFIG_REJECTED");
    this.#origin = coreOrigin(origin);
    this.#auth = auth;
    this.#serviceAuth = serviceAuth;
    this.#transport = transport;
    this.#timeoutMs = timeoutMs;
    this.#nearestProvidersEnabled = optionalCapabilities?.nearestProviders === true;
    this.#claimLookupEnabled = optionalCapabilities?.claimLookup === true;
  }

  async resolveSession(localToken: string): Promise<VerifiedSession | null> {
    const session = this.#auth.resolveSession(localToken);
    return session && this.#sessionExpiry(session) > Date.now() ? session : null;
  }

  sessionSignal(session: VerifiedSession): AbortSignal {
    const grant = this.#auth.grantFor(session);
    const remaining = this.#sessionExpiry(session) - Date.now();
    if (!grant || remaining <= 0) return AbortSignal.abort();
    return AbortSignal.any([grant.signal, AbortSignal.timeout(remaining)]);
  }

  #sessionExpiry(session: VerifiedSession): number {
    const ais = this.#sessions.get(session);
    return Math.min(session.expiresAt, ais?.issued?.expiresAt ?? Infinity, ais?.contextExpiresAt ?? Infinity);
  }

  async revokeSession(localToken: string): Promise<void> {
    const session = this.#auth.revokeSession(localToken);
    if (!session) throw new CoreReadError("VERIFICATION_REQUIRED", { step: "session-validation", upstreamStatus: null, reason: "missing-session" });
    const pending = this.#revocations.get(session);
    if (pending) return pending;
    const slot = this.#sessions.get(session);
    if (!slot) {
      this.#auth.releaseSession?.(localToken);
      return;
    }
    const revoke = (async () => {
      // In-flight issuance can finish so logout can revoke its token.
      const ais = await slot.pending.catch(() => slot.issued);
      if (!ais && slot.issuanceUnconfirmed) {
        throw new CoreReadError("CORE_UNAVAILABLE", { step: "ais-issue", upstreamStatus: null, reason: "unconfirmed-issuance" });
      }
      if (ais && (ais.expiresAt === undefined || ais.expiresAt > Date.now())) {
        await coreDeadline(this.#timeoutMs, undefined, async (signal, ensureOpen) => {
          const response = await this.#send("ais-revoke", "/session/revoke", { memberToken: ais.token }, signal, ensureOpen);
          const value = record(response.value, "ais-revoke", response.elapsedMs);
          if (value.memberToken !== ais.token) throw invalidResponse("ais-revoke", "token-mismatch", response.elapsedMs);
          if (value.isRevoked !== true) throw invalidResponse("ais-revoke", "field:isRevoked", response.elapsedMs);
          date(value.revokedAtUtc, "ais-revoke", "field:revokedAtUtc", response.elapsedMs);
        }, "ais-revoke");
      }
      this.#sessions.delete(session);
      this.#auth.releaseSession?.(localToken);
    })().finally(() => { this.#revocations.delete(session); });
    this.#revocations.set(session, revoke);
    return revoke;
  }

  async getCoverage(_session: VerifiedSession, _serviceCode: ServiceCode): Promise<Coverage> {
    throw new CoreReadError("UNSUPPORTED_SERVICE");
  }

  async findNearestProviders(session: VerifiedSession, input: unknown, signal?: AbortSignal): Promise<readonly NearbyProvider[]> {
    if (!this.#nearestProvidersEnabled) throw new CoreReadError("CAPABILITY_DISABLED");
    const { params, type } = providerQuery(input);
    return this.#read(session, "nearest-providers", "/nearest-providers?" + params, undefined, signal,
      (value, _ais, _grant, elapsedMs) => nearbyProviders(value, type, elapsedMs));
  }

  async lookupClaim(session: VerifiedSession, claimNumber: unknown, signal?: AbortSignal): Promise<ClaimStatus> {
    if (!this.#claimLookupEnabled) throw new CoreReadError("CAPABILITY_DISABLED");
    if (typeof claimNumber !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(claimNumber)) {
      throw new CoreReadError("INVALID_CLAIM_REFERENCE");
    }
    return this.#read(session, "claim-lookup", "/claims/" + encodeURIComponent(claimNumber), undefined, signal,
      (value, ais, _grant, elapsedMs) => claimStatus(value, claimNumber, ais.token, elapsedMs));
  }

  async getMemberContext(session: VerifiedSession, signal?: AbortSignal): Promise<MemberContext> {
    return this.#readMemberContext(session, signal, (context, elapsedMs) => ({
      individualRemainingAmount: individualBalance(context.individualRemainingAmount, elapsedMs)
    }));
  }

  async getMemberPolicyFact<F extends MemberPolicyField>(
    session: VerifiedSession, field: F, signal?: AbortSignal
  ): Promise<MemberPolicyFacts[F] | null> {
    return this.#readMemberContext(session, signal, (context, elapsedMs) => {
      const value = context[field];
      return value === null || value === undefined ? null : memberPolicyParsers[field](value, elapsedMs);
    });
  }

  #readMemberContext<T>(
    session: VerifiedSession, signal: AbortSignal | undefined, project: (context: Record<string, unknown>, elapsedMs: number) => T
  ): Promise<T> {
    return this.#read(session, "context", "/context", undefined, signal, (value, ais, grant, elapsedMs, boundContextExpiry) => {
      const { context, expiresAt } = scopedContext(value, ais, grant.tenantCode, elapsedMs);
      const result = project(context, elapsedMs);
      boundContextExpiry(expiresAt);
      return result;
    });
  }

  async estimateCategoryCoverage(
    session: VerifiedSession, estimate: CategoryEstimateRequest, signal?: AbortSignal
  ): Promise<CategoryEstimate> {
    const request = parseCategoryEstimate(estimate);
    return this.#read(session, "category-estimate", "/check-coverage", { ...request, providerCode: null }, signal, (value, _ais, _grant, elapsedMs) => {
      const step: CoreDiagnosticStep = "category-estimate";
      const result = record(value, step, elapsedMs);
      if (result.isReadOnlySimulation !== true) throw invalidResponse(step, "field:isReadOnlySimulation", elapsedMs);
      if (result.benefitCategory !== request.benefitCategory || result.estimatedCost !== request.estimatedCost) {
        throw invalidResponse(step, "echo-mismatch", elapsedMs);
      }
      return {
        ...request,
        isEligible: flag(result.isEligible, step, "field:isEligible", elapsedMs),
        isCovered: flag(result.isCovered, step, "field:isCovered", elapsedMs),
        requiresPreApproval: flag(result.requiresPreApproval, step, "field:requiresPreApproval", elapsedMs),
        copayPercent: amount(result.copayPercent, 100, step, "field:copayPercent", elapsedMs),
        memberCopayAmount: amount(result.memberCopayAmount, Number.MAX_VALUE, step, "field:memberCopayAmount", elapsedMs),
        insurerShareAmount: amount(result.insurerShareAmount, Number.MAX_VALUE, step, "field:insurerShareAmount", elapsedMs),
        individualRemainingBefore: amount(result.individualRemainingBefore, Number.MAX_VALUE, step, "field:individualRemainingBefore", elapsedMs),
        subLimitRemainingBefore: nullableAmount(result.subLimitRemainingBefore, step, "field:subLimitRemainingBefore", elapsedMs)
      };
    });
  }

  async lookupServiceCoverage(
    session: VerifiedSession, query: string, signal?: AbortSignal, exact?: "exact-code"
  ): Promise<ServiceLookup> {
    const grant = this.#auth.grantFor(session);
    if (!grant) throw new CoreReadError("VERIFICATION_REQUIRED", { step: "session-validation", upstreamStatus: null, reason: "inactive-grant" });
    if (!(exact ? CORE_SERVICE_CODE : /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} ()/_-]{0,119}$/u).test(query) ||
        query.toLowerCase().includes(grant.verifiedCardNumber.toLowerCase())) {
      throw new CoreReadError("UNSUPPORTED_SERVICE");
    }
    const params = new URLSearchParams({ query });
    return this.#read(session, "service-lookup", "/services/coverage?" + params, undefined, signal, (value, ais, _grant, elapsedMs) => {
      const step: CoreDiagnosticStep = "service-lookup";
      const result = record(value, step, elapsedMs);
      if (result.memberToken !== ais.token) throw invalidResponse(step, "token-mismatch", elapsedMs);
      if (result.isReadOnlyLookup !== true) throw invalidResponse(step, "field:isReadOnlyLookup", elapsedMs);
      if (typeof result.searchQuery !== "string" || result.searchQuery.trim().toLowerCase() !== query.trim().toLowerCase()) {
        throw invalidResponse(step, "echo-mismatch", elapsedMs);
      }
      const matches = result.matchedServices;
      if (matches === null) return { kind: "unknown" };
      if (!Array.isArray(matches)) {
        throw invalidResponse(step, "field:matchedServices", elapsedMs);
      }
      if (matches.length === 0) return { kind: "unknown" };
      if (matches.length === 1 && !exact) return { kind: "match", coverage: serviceCoverage(matches[0], elapsedMs) };
      const code = query.toLowerCase();
      const exactMatches = matches.filter((candidate: unknown) => isRecord(candidate) &&
        typeof candidate.serviceCode === "string" && candidate.serviceCode.toLowerCase() === code);
      if (exactMatches.length === 1) return { kind: "match", coverage: serviceCoverage(exactMatches[0], elapsedMs) };
      if (exactMatches.length > 1) return { kind: "ambiguous", services: [] };
      if (exact) return { kind: "unknown" };
      const services = matches.map((candidate: unknown) => catalogService(candidate, elapsedMs));
      const counts = new Map<string, number>();
      for (const { serviceCode } of services) {
        const key = serviceCode.toLowerCase();
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      const unique = services.filter(({ serviceCode }) => counts.get(serviceCode.toLowerCase()) === 1);
      return { kind: "ambiguous", services: unique };
    });
  }

  async #send(
    step: CoreDiagnosticStep, path: string, body: unknown, signal: AbortSignal, ensureOpen: () => void
  ): Promise<{ value: unknown; elapsedMs: number }> {
    const jwt = await this.#serviceAuth.accessToken(signal);
    ensureOpen();
    const response = await requestCore(this.#transport, this.#origin, "/api/AiGateway" + path, body, jwt, signal, step);
    if (response.status === 200) return { value: response.value, elapsedMs: response.elapsedMs };
    if (response.status === 401 || response.status === 403) this.#serviceAuth.invalidate(jwt);
    if (step === "claim-lookup" && [401, 403, 404].includes(response.status)) {
      throw new CoreReadError("CLAIM_UNAVAILABLE");
    }
    const denied = path === "/session/revoke" ? "CORE_UNAVAILABLE" : "VERIFICATION_REQUIRED";
    if (response.status === 401 || response.status === 403) {
      throw new CoreReadError(denied, { step, upstreamStatus: response.status, elapsedMs: response.elapsedMs, reason: "http-status" });
    }
    throw new CoreReadError(response.status === 404 ? denied : "CORE_UNAVAILABLE", {
      step,
      upstreamStatus: response.status,
      elapsedMs: response.elapsedMs,
      reason: response.status === 429 ? "rate-limited" : "http-status"
    });
  }

  #open(session: VerifiedSession, grant: CoreMemberGrant, waiter: () => void): AisSlot {
    const current = this.#sessions.get(session);
    if (current) {
      current.waiters.add(waiter);
      return current;
    }

    const waiters = new Set([waiter]);
    const pending = coreDeadline(this.#timeoutMs, undefined, async (signal, ensureOpen) => {
      const jwt = await this.#serviceAuth.accessToken(AbortSignal.any([signal, grant.signal]));
      ensureOpen();
      if (this.#auth.grantFor(session) !== grant || session.expiresAt <= Date.now()) {
        throw new CoreReadError("VERIFICATION_REQUIRED", { step: "session-validation", upstreamStatus: null, reason: "inactive-grant" });
      }
      const hasActiveWaiter = [...waiters].some((check) => {
        try {
          check();
          return true;
        } catch {
          return false;
        }
      });
      if (!hasActiveWaiter) throw new CoreReadError("CORE_CANCELLED", { step: "ais-issue", upstreamStatus: null, reason: "cancelled" });
      // A lost response can leave a grant at Core without a token we can revoke.
      slot.issuanceUnconfirmed = true;
      const result = await requestCore(this.#transport, this.#origin, "/api/AiGateway/session", {
        verifiedCardNumber: grant.verifiedCardNumber, ttlMinutes: AIS_TTL_MINUTES
      }, jwt, signal, "ais-issue");
      if (result.status === 401 || result.status === 403) this.#serviceAuth.invalidate(jwt);
      if ([400, 401, 403, 404].includes(result.status)) {
        slot.issuanceUnconfirmed = false;
        throw new CoreReadError("VERIFICATION_REQUIRED", {
          step: "ais-issue", upstreamStatus: result.status, elapsedMs: result.elapsedMs, reason: "http-status"
        });
      }
      if (result.status !== 200) {
        throw new CoreReadError("CORE_UNAVAILABLE", {
          step: "ais-issue",
          upstreamStatus: result.status,
          elapsedMs: result.elapsedMs,
          reason: result.status === 429 ? "rate-limited" : "http-status"
        });
      }
      const issued = record(result.value, "ais-issue", result.elapsedMs);
      if (typeof issued.memberToken !== "string" || !/^AIS-[A-Za-z0-9_-]{1,252}$/.test(issued.memberToken)) {
        throw invalidResponse("ais-issue", "field:memberToken", result.elapsedMs);
      }
      // Keep the issued token for cleanup even when its accompanying grant metadata is invalid.
      slot.issued = { token: issued.memberToken };
      slot.issuanceUnconfirmed = false;
      const expiresAt = date(issued.expiresAtUtc, "ais-issue", "field:expiresAtUtc", result.elapsedMs);
      const now = Date.now();
      if (expiresAt > now + (AIS_TTL_MINUTES * 60 + 30) * 1000) {
        throw invalidResponse("ais-issue", "clock-skew", result.elapsedMs);
      }
      const ais = { token: issued.memberToken, expiresAt };
      slot.issued = ais;
      if (expiresAt <= now) throw invalidResponse("ais-issue", "expired", result.elapsedMs);
      if (issued.tenantCode !== grant.tenantCode) throw invalidResponse("ais-issue", "tenant-mismatch", result.elapsedMs);
      return ais;
    }, "ais-issue");
    const slot: AisSlot = { pending, waiters };
    this.#sessions.set(session, slot);
    void pending.catch(() => {
      if (!slot.issued && !slot.issuanceUnconfirmed && this.#sessions.get(session) === slot) this.#sessions.delete(session);
    });
    return slot;
  }

  async #read<T>(
    session: VerifiedSession, step: CoreDiagnosticStep, path: string, body: unknown, callerSignal: AbortSignal | undefined,
    parse: (value: unknown, ais: AisSession, grant: CoreMemberGrant, elapsedMs: number,
      boundContextExpiry: (expiresAt: number) => void) => T
  ): Promise<T> {
    const grant = this.#auth.grantFor(session);
    if (!grant || grant.signal.aborted || session.expiresAt <= Date.now()) {
      throw new CoreReadError("VERIFICATION_REQUIRED", { step: "session-validation", upstreamStatus: null, reason: "inactive-grant" });
    }
    const signal = callerSignal ? AbortSignal.any([callerSignal, grant.signal]) : grant.signal;
    let ais: AisSession | undefined;
    let expiresAt = this.#sessionExpiry(session);
    const ensureActive = () => {
      if (this.#auth.grantFor(session) !== grant || Date.now() >= expiresAt) {
        throw new CoreReadError("VERIFICATION_REQUIRED", { step: "session-validation", upstreamStatus: null, reason: "session-expired-or-revoked" });
      }
    };
    const boundContextExpiry = (contextExpiry: number) => {
      expiresAt = Math.min(expiresAt, contextExpiry);
      const slot = this.#sessions.get(session);
      if (slot) slot.contextExpiresAt = Math.min(slot.contextExpiresAt ?? Infinity, contextExpiry);
      ensureActive();
    };
    try {
      const result = await coreDeadline(this.#timeoutMs, signal, async (deadline, ensureOpen) => {
        const slot = this.#open(session, grant, ensureOpen);
        try {
          ais = await awaitCore(slot.pending, deadline, "ais-issue");
        } catch (error) {
          if (slot.issuanceUnconfirmed && error instanceof CoreReadError && !error.diagnostic) {
            throw new CoreReadError(error.code, { step: "ais-issue", upstreamStatus: null, reason: "unconfirmed-issuance" });
          }
          throw error;
        } finally {
          slot.waiters.delete(ensureOpen);
        }
        const active = ais;
        expiresAt = Math.min(expiresAt, active.expiresAt);
        const send = (requestStep: CoreDiagnosticStep, route: string, input?: unknown) => {
          ensureActive();
          const readSignal = AbortSignal.any([deadline, AbortSignal.timeout(Math.max(1, expiresAt - Date.now()))]);
          return awaitCore(this.#send(requestStep, "/" + encodeURIComponent(active.token) + route, input, readSignal, () => {
            ensureActive();
            ensureOpen();
          }), readSignal, requestStep);
        };
        if (path !== "/context") {
          const response = await send("context", "/context");
          ensureActive();
          ensureOpen();
          const { context, expiresAt: contextExpiry } = scopedContext(response.value, active, grant.tenantCode, response.elapsedMs);
          individualBalance(context.individualRemainingAmount, response.elapsedMs);
          boundContextExpiry(contextExpiry);
        }
        const response = await send(step, path, body);
        ensureActive();
        ensureOpen();
        return parse(response.value, active, grant, response.elapsedMs, boundContextExpiry);
      }, step);
      ensureActive();
      return result;
    } catch (error) {
      ensureActive();
      throw error;
    }
  }
}
