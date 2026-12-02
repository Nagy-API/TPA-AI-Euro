import type { Coverage, ServiceCode, VerifiedSession } from "../contracts.ts";
import {
  CoreReadError, parseCategoryEstimate, type CategoryEstimate, type CategoryEstimateRequest, type CoreMemberAuth,
  type CoreMemberBackend, type CoreMemberGrant, type CoreServiceAuth, type MemberContext, type ServiceCoverage
} from "../ports/core-member.ts";
import { isRecord } from "../record-validation.ts";
import { awaitCore, coreDeadline, coreOrigin, requestCore } from "./core-http.ts";

const AIS_TTL_MINUTES = 5;
type AisSession = Readonly<{ token: string; expiresAt: number }>;
type AisSlot = { pending: Promise<AisSession>; waiters: Set<() => void>; expiresAt?: number };

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new CoreReadError("INVALID_CORE_RESPONSE");
  return value;
}

function amount(value: unknown, max = Number.MAX_VALUE): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max) {
    throw new CoreReadError("INVALID_CORE_RESPONSE");
  }
  return value;
}

function nullableAmount(value: unknown): number | null {
  return value === null ? null : amount(value);
}

function flag(value: unknown): boolean {
  if (typeof value !== "boolean") throw new CoreReadError("INVALID_CORE_RESPONSE");
  return value;
}

function date(value: unknown): number {
  const timestamp = typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/.test(value)
    ? Date.parse(value) : NaN;
  if (!Number.isFinite(timestamp)) throw new CoreReadError("INVALID_CORE_RESPONSE");
  return timestamp;
}

function serviceCoverage(value: unknown): ServiceCoverage {
  const item = record(value);
  if (typeof item.serviceCode !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(item.serviceCode) ||
      typeof item.serviceName !== "string" || !item.serviceName.trim() || item.serviceName.length > 120 ||
      /[\p{Cc}\p{Cf}]/u.test(item.serviceName)) throw new CoreReadError("INVALID_CORE_RESPONSE");
  return {
    serviceCode: item.serviceCode,
    serviceName: item.serviceName,
    isCoveredByPolicy: flag(item.isCoveredByPolicy),
    requiresPreApproval: flag(item.requiresPreApproval),
    copayPercent: amount(item.copayPercent, 100),
    insurerCoveragePercent: amount(item.insurerCoveragePercent, 100),
    individualRemainingAmount: amount(item.individualRemainingAmount),
    categorySubLimitRemainingAmount: nullableAmount(item.categorySubLimitRemainingAmount),
    indicativeNetworkPriceEgp: nullableAmount(item.indicativeNetworkPriceEgp)
  };
}

export class CoreGatewayAdapter implements CoreMemberBackend {
  readonly #origin: string;
  readonly #auth: CoreMemberAuth;
  readonly #serviceAuth: CoreServiceAuth;
  readonly #transport: typeof fetch;
  readonly #timeoutMs: number;
  readonly #sessions = new WeakMap<VerifiedSession, AisSlot>();
  readonly #revocations = new WeakMap<VerifiedSession, Promise<void>>();

  constructor({ origin, auth, serviceAuth, transport = fetch, timeoutMs = 5000 }: {
    origin: string; auth: CoreMemberAuth; serviceAuth: CoreServiceAuth; transport?: typeof fetch; timeoutMs?: number;
  }) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) throw new Error("CORE_CONFIG_REJECTED");
    this.#origin = coreOrigin(origin);
    this.#auth = auth;
    this.#serviceAuth = serviceAuth;
    this.#transport = transport;
    this.#timeoutMs = timeoutMs;
  }

  async resolveSession(localToken: string): Promise<VerifiedSession | null> {
    const session = this.#auth.resolveSession(localToken);
    return session && (this.#sessions.get(session)?.expiresAt ?? Infinity) > Date.now() ? session : null;
  }

  async revokeSession(localToken: string): Promise<void> {
    const session = this.#auth.revokeSession(localToken);
    if (!session) throw new CoreReadError("VERIFICATION_REQUIRED");
    const pending = this.#revocations.get(session);
    if (pending) return pending;
    const slot = this.#sessions.get(session);
    if (!slot) return;
    const revoke = (async () => {
      // In-flight issuance can finish so logout can revoke its token.
      const ais = await slot.pending.catch(() => undefined);
      if (ais && ais.expiresAt > Date.now()) {
        await coreDeadline(this.#timeoutMs, undefined, async (signal, ensureOpen) => {
          const value = record(await this.#send("/session/revoke", { memberToken: ais.token }, signal, ensureOpen));
          if (value.memberToken !== ais.token || value.isRevoked !== true) throw new CoreReadError("INVALID_CORE_RESPONSE");
          date(value.revokedAtUtc);
        });
      }
      this.#sessions.delete(session);
    })().finally(() => { this.#revocations.delete(session); });
    this.#revocations.set(session, revoke);
    return revoke;
  }

  async getCoverage(_session: VerifiedSession, _serviceCode: ServiceCode): Promise<Coverage> {
    throw new CoreReadError("UNSUPPORTED_SERVICE");
  }

  async getMemberContext(session: VerifiedSession, signal?: AbortSignal): Promise<MemberContext> {
    return this.#read(session, "/context", undefined, signal, (value, ais, grant) => {
      const context = record(value);
      if (context.memberToken !== ais.token || context.tenantCode !== grant.tenantCode ||
          date(context.sessionExpiresAtUtc) !== ais.expiresAt) throw new CoreReadError("INVALID_CORE_RESPONSE");
      return { individualRemainingAmount: amount(context.individualRemainingAmount) };
    });
  }

  async estimateCategoryCoverage(
    session: VerifiedSession, estimate: CategoryEstimateRequest, signal?: AbortSignal
  ): Promise<CategoryEstimate> {
    const request = parseCategoryEstimate(estimate);
    return this.#read(session, "/check-coverage", { ...request, providerCode: null }, signal, (value) => {
      const result = record(value);
      if (result.isReadOnlySimulation !== true || result.benefitCategory !== request.benefitCategory ||
          result.estimatedCost !== request.estimatedCost) throw new CoreReadError("INVALID_CORE_RESPONSE");
      return {
        ...request,
        isEligible: flag(result.isEligible),
        isCovered: flag(result.isCovered),
        requiresPreApproval: flag(result.requiresPreApproval),
        copayPercent: amount(result.copayPercent, 100),
        memberCopayAmount: amount(result.memberCopayAmount),
        insurerShareAmount: amount(result.insurerShareAmount),
        individualRemainingBefore: amount(result.individualRemainingBefore),
        subLimitRemainingBefore: nullableAmount(result.subLimitRemainingBefore)
      };
    });
  }

  async lookupServiceCoverage(session: VerifiedSession, query: string, signal?: AbortSignal): Promise<ServiceCoverage | null> {
    const grant = this.#auth.grantFor(session);
    if (!grant) throw new CoreReadError("VERIFICATION_REQUIRED");
    if (!/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} ()/-]{0,119}$/u.test(query) ||
        query.toLowerCase().includes(grant.verifiedCardNumber.toLowerCase())) {
      throw new CoreReadError("UNSUPPORTED_SERVICE");
    }
    const params = new URLSearchParams({ query });
    return this.#read(session, "/services/coverage?" + params, undefined, signal, (value, ais) => {
      const result = record(value);
      if (result.memberToken !== ais.token || result.isReadOnlyLookup !== true || result.searchQuery !== query ||
          (result.matchedServices !== null && !Array.isArray(result.matchedServices))) {
        throw new CoreReadError("INVALID_CORE_RESPONSE");
      }
      return result.matchedServices?.length === 1 ? serviceCoverage(result.matchedServices[0]) : null;
    });
  }

  async #send(path: string, body: unknown, signal: AbortSignal, ensureOpen: () => void): Promise<unknown> {
    const jwt = await this.#serviceAuth.accessToken(signal);
    ensureOpen();
    const response = await requestCore(this.#transport, this.#origin, "/api/AiGateway" + path, body, jwt, signal);
    if (response.status === 200) return response.value;
    if (response.status === 401 || response.status === 403) {
      this.#serviceAuth.invalidate(jwt);
      throw new CoreReadError("VERIFICATION_REQUIRED");
    }
    throw new CoreReadError(response.status === 404 ? "VERIFICATION_REQUIRED" : "CORE_UNAVAILABLE");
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
        throw new CoreReadError("VERIFICATION_REQUIRED");
      }
      const hasActiveWaiter = [...waiters].some((check) => {
        try {
          check();
          return true;
        } catch {
          return false;
        }
      });
      if (!hasActiveWaiter) throw new CoreReadError("CORE_CANCELLED");
      const result = await requestCore(this.#transport, this.#origin, "/api/AiGateway/session", {
        verifiedCardNumber: grant.verifiedCardNumber, ttlMinutes: AIS_TTL_MINUTES
      }, jwt, signal);
      if (result.status === 401 || result.status === 403) this.#serviceAuth.invalidate(jwt);
      if (result.status !== 200) throw new CoreReadError(
        [400, 401, 403, 404].includes(result.status) ? "VERIFICATION_REQUIRED" : "CORE_UNAVAILABLE"
      );
      const issued = record(result.value);
      const expiresAt = date(issued.expiresAtUtc);
      if (typeof issued.memberToken !== "string" || !/^AIS-[A-Za-z0-9_-]{1,252}$/.test(issued.memberToken) ||
          issued.tenantCode !== grant.tenantCode || expiresAt <= Date.now() ||
          expiresAt > Date.now() + (AIS_TTL_MINUTES * 60 + 30) * 1000) {
        throw new CoreReadError("INVALID_CORE_RESPONSE");
      }
      return { token: issued.memberToken, expiresAt };
    });
    const slot: AisSlot = { pending, waiters };
    this.#sessions.set(session, slot);
    void pending.then((ais) => { slot.expiresAt = ais.expiresAt; }, () => {
      if (this.#sessions.get(session) === slot) this.#sessions.delete(session);
    });
    return slot;
  }

  async #read<T>(
    session: VerifiedSession, path: string, body: unknown, callerSignal: AbortSignal | undefined,
    parse: (value: unknown, ais: AisSession, grant: CoreMemberGrant) => T
  ): Promise<T> {
    const grant = this.#auth.grantFor(session);
    if (!grant || grant.signal.aborted || session.expiresAt <= Date.now()) throw new CoreReadError("VERIFICATION_REQUIRED");
    const signal = callerSignal ? AbortSignal.any([callerSignal, grant.signal]) : grant.signal;
    let ais: AisSession | undefined;
    const ensureActive = () => {
      if (this.#auth.grantFor(session) !== grant || Date.now() >= Math.min(session.expiresAt, ais?.expiresAt ?? Infinity)) {
        throw new CoreReadError("VERIFICATION_REQUIRED");
      }
    };
    try {
      const result = await coreDeadline(this.#timeoutMs, signal, async (deadline, ensureOpen) => {
        const slot = this.#open(session, grant, ensureOpen);
        try {
          ais = await awaitCore(slot.pending, deadline);
        } finally {
          slot.waiters.delete(ensureOpen);
        }
        ensureActive();
        const active = ais;
        const expiresAfterMs = Math.max(1, Math.ceil(Math.min(session.expiresAt, active.expiresAt) - Date.now()));
        const readSignal = AbortSignal.any([deadline, AbortSignal.timeout(expiresAfterMs)]);
        const value = await awaitCore(this.#send("/" + encodeURIComponent(active.token) + path, body, readSignal, () => {
          ensureActive();
          ensureOpen();
        }), readSignal);
        ensureActive();
        return parse(value, active, grant);
      });
      ensureActive();
      return result;
    } catch (error) {
      ensureActive();
      throw error;
    }
  }
}
