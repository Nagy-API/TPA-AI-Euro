import { createHash, randomBytes } from "node:crypto";
import type { VerifiedSession } from "../contracts.ts";
import { CoreReadError, type CoreMemberAuth, type CoreMemberGrant, type CoreMemberOtp } from "../ports/core-member.ts";
import { isRecord } from "../record-validation.ts";
import { coreSubject, decodeCoreAuth, utcExpiry } from "./core-auth-response.ts";
import { coreDeadline, coreOrigin, requestCore } from "./core-http.ts";
import type { DeliverOperatorOtp } from "./core-operator-otp.ts";

const OTP_WINDOW_MS = 5 * 60_000;
const LOCAL_SESSION_MS = 15 * 60_000;
const RESEND_MS = 30_000;
const MAX_SESSIONS = 64;
const identity = /^[A-Za-z0-9_-]{1,64}$/;
const phone = /^\+?[0-9]{8,15}$/;
const opaque = /^[A-Za-z0-9_-]{43}$/;
const otpCode = /^[0-9]{6}$/;

type Account = {
  cardNumber: string; mobileNumber: string; tenantCode: string; subjectId: string; nextRequestAt: number; challengeId?: string;
};
type Challenge = { account: Account; expiresAt: number; attempts: number; inFlight: boolean };
type LocalGrant = { session: VerifiedSession; lifetime: AbortController };

function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

function tokenKey(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** The operator allowlist limits eligibility for OTP. Only successful upstream verification establishes identity. */
export class CoreMemberOtpAuth implements CoreMemberAuth, CoreMemberOtp {
  readonly #origin: string;
  readonly #transport: typeof fetch;
  readonly #deliverOperatorOtp?: DeliverOperatorOtp;
  readonly #accounts = new Map<string, Account>();
  readonly #challenges = new Map<string, Challenge>();
  readonly #sessions = new Map<string, LocalGrant>();
  readonly #grants = new WeakMap<VerifiedSession, CoreMemberGrant>();

  constructor(
    origin: string, syntheticMembers: string, transport = fetch, deliverOperatorOtp?: DeliverOperatorOtp
  ) {
    this.#origin = coreOrigin(origin);
    this.#transport = transport;
    this.#deliverOperatorOtp = deliverOperatorOtp;
    try {
      const accounts: unknown = JSON.parse(syntheticMembers);
      if (!Array.isArray(accounts) || accounts.length < 1 || accounts.length > 16) throw new Error();
      for (const account of accounts) {
        if (!isRecord(account) || Object.keys(account).length !== 4 ||
            typeof account.cardNumber !== "string" || !identity.test(account.cardNumber) ||
            typeof account.mobileNumber !== "string" || !phone.test(account.mobileNumber) ||
            typeof account.tenantCode !== "string" || !identity.test(account.tenantCode) ||
            this.#accounts.has(account.cardNumber)) throw new Error();
        const subjectId = coreSubject(account.subjectId);
        if (!subjectId) throw new Error();
        const { cardNumber, mobileNumber, tenantCode } = account;
        this.#accounts.set(cardNumber, { cardNumber, mobileNumber, tenantCode, subjectId, nextRequestAt: 0 });
      }
    } catch {
      throw new Error("CORE_CONFIG_REJECTED");
    }
  }

  async identify(input: unknown, signal: AbortSignal): Promise<{ challengeId: string }> {
    if (!isRecord(input) || Object.keys(input).length !== 2 ||
        typeof input.cardNumber !== "string" || !identity.test(input.cardNumber) ||
        typeof input.mobileNumber !== "string" || !phone.test(input.mobileNumber)) {
      throw new CoreReadError("INVALID_AUTH_REQUEST");
    }
    const challengeId = randomToken();
    const account = this.#accounts.get(input.cardNumber);
    if (!account || account.mobileNumber !== input.mobileNumber) return { challengeId };
    const now = Date.now();
    if (account.nextRequestAt > now) return { challengeId };
    account.nextRequestAt = now + RESEND_MS;
    if (account.challengeId) this.#challenges.delete(account.challengeId);
    account.challengeId = challengeId;
    let response: { value: unknown; elapsedMs: number } | undefined;
    try {
      response = await this.#authRequest("otp-request", "/api/Auth/member/request-otp", {
        cardNumber: account.cardNumber, mobileNumber: account.mobileNumber
      }, signal);
    } catch (error) {
      if (error instanceof CoreReadError && error.code === "CORE_AUTH_RATE_LIMITED") return { challengeId };
      throw error;
    }
    if (response === undefined) return { challengeId };
    const { value: result, elapsedMs } = response;
    if (!isRecord(result)) {
      throw new CoreReadError("CORE_AUTH_UNAVAILABLE", { step: "otp-request", upstreamStatus: 200, elapsedMs, reason: "not-object" });
    }
    if (result.cardNumber !== account.cardNumber) {
      throw new CoreReadError("CORE_AUTH_UNAVAILABLE", { step: "otp-request", upstreamStatus: 200, elapsedMs, reason: "card-mismatch" });
    }
    if (!this.#displayField(result.maskedMobile, 64)) {
      throw new CoreReadError("CORE_AUTH_UNAVAILABLE", { step: "otp-request", upstreamStatus: 200, elapsedMs, reason: "field:maskedMobile" });
    }
    if (!this.#displayField(result.message, 500)) {
      throw new CoreReadError("CORE_AUTH_UNAVAILABLE", { step: "otp-request", upstreamStatus: 200, elapsedMs, reason: "field:message" });
    }
    const preview = result.devOtpPreview;
    if (preview !== undefined && preview !== null && (typeof preview !== "string" || !otpCode.test(preview))) {
      throw new CoreReadError("CORE_AUTH_UNAVAILABLE", { step: "otp-request", upstreamStatus: 200, elapsedMs, reason: "field:devOtpPreview" });
    }
    if (signal.aborted) {
      throw new CoreReadError("CORE_CANCELLED", { step: "otp-request", upstreamStatus: 200, elapsedMs, reason: "cancelled" });
    }
    const expiresAt = Math.min(utcExpiry(result.expiresAtUtc, now, "otp-request", elapsedMs), now + OTP_WINDOW_MS);
    this.#challenges.set(challengeId, { account, expiresAt, attempts: 0, inFlight: false });
    if (typeof preview === "string") this.#deliverOperatorOtp?.(preview, expiresAt);
    return { challengeId };
  }

  async verify(challengeId: string, input: unknown, signal: AbortSignal) {
    if (!isRecord(input) || Object.keys(input).length !== 1 ||
        typeof input.oneTimeCode !== "string" || !otpCode.test(input.oneTimeCode)) {
      throw new CoreReadError("INVALID_AUTH_REQUEST");
    }
    const challenge = this.#challenges.get(challengeId);
    if (!challenge || challenge.inFlight || challenge.attempts >= 5 || challenge.expiresAt <= Date.now()) return null;
    const preflightNow = Date.now();
    this.#pruneSessions(preflightNow);
    if (this.#activeSessionCount(preflightNow) >= MAX_SESSIONS || this.#sessions.size >= MAX_SESSIONS * 2) {
      throw new CoreReadError("CORE_AUTH_RATE_LIMITED", { step: "otp-verify", upstreamStatus: null, elapsedMs: 0, reason: "session-capacity" });
    }
    challenge.attempts++;
    challenge.inFlight = true;
    try {
      const response = await this.#authRequest("otp-verify", "/api/Auth/member/verify-otp", {
        cardNumber: challenge.account.cardNumber, otpCode: input.oneTimeCode
      }, signal);
      if (response === undefined) return null;
      const decodeNow = Date.now();
      const verified = decodeCoreAuth(
        response.value, "Member", decodeNow, "otp-verify", response.elapsedMs
      );
      const expectedTenant = challenge.account.tenantCode;
      if (verified.subject !== challenge.account.subjectId) {
        throw new CoreReadError("CORE_AUTH_UNAVAILABLE", {
          step: "otp-verify", upstreamStatus: 200, elapsedMs: response.elapsedMs, reason: "subject-mismatch"
        });
      }
      if (verified.tenantCode !== expectedTenant) {
        throw new CoreReadError("CORE_AUTH_UNAVAILABLE", {
          step: "otp-verify", upstreamStatus: 200, elapsedMs: response.elapsedMs, reason: "tenant-mismatch"
        });
      }
      if (signal.aborted) {
        throw new CoreReadError("CORE_CANCELLED", {
          step: "otp-verify", upstreamStatus: 200, elapsedMs: response.elapsedMs, reason: "cancelled"
        });
      }
      const now = Date.now();
      const expiresAt = Math.min(verified.expiresAt, now + LOCAL_SESSION_MS);
      if (expiresAt <= now) {
        throw new CoreReadError("CORE_AUTH_UNAVAILABLE", {
          step: "otp-verify", upstreamStatus: 200, elapsedMs: response.elapsedMs, reason: "expired"
        });
      }
      if (this.#challenges.get(challengeId) !== challenge || challenge.expiresAt <= now) return null;
      this.#pruneSessions(now);
      if (this.#activeSessionCount(now) >= MAX_SESSIONS || this.#sessions.size >= MAX_SESSIONS * 2) {
        this.#challenges.delete(challengeId);
        throw new CoreReadError("CORE_AUTH_RATE_LIMITED", {
          step: "otp-verify", upstreamStatus: 200, elapsedMs: response.elapsedMs, reason: "session-capacity"
        });
      }
      this.#challenges.delete(challengeId);
      const sessionToken = randomToken();
      const session = Object.freeze({ memberKey: verified.subject, tenantKey: expectedTenant, expiresAt });
      const lifetime = new AbortController();
      const grant = Object.freeze({
        verifiedCardNumber: challenge.account.cardNumber, tenantCode: expectedTenant, signal: lifetime.signal
      });
      this.#sessions.set(tokenKey(sessionToken), { session, lifetime });
      this.#grants.set(session, grant);
      return { sessionToken, sessionExpiresAt: new Date(expiresAt).toISOString() };
    } finally {
      challenge.inFlight = false;
    }
  }

  resolveSession(localToken: string): VerifiedSession | null {
    const record = this.#localRecord(localToken);
    return record && this.grantFor(record.session) ? record.session : null;
  }

  grantFor(session: VerifiedSession): CoreMemberGrant | null {
    const grant = this.#grants.get(session);
    return grant && !grant.signal.aborted && session.expiresAt > Date.now() ? grant : null;
  }

  revokeSession(localToken: string): VerifiedSession | null {
    const record = this.#localRecord(localToken);
    if (!record) return null;
    record.lifetime.abort();
    return record.session;
  }

  releaseSession(localToken: string): void {
    if (!opaque.test(localToken)) return;
    const key = tokenKey(localToken);
    const record = this.#sessions.get(key);
    if (record?.lifetime.signal.aborted) this.#sessions.delete(key);
  }

  #pruneSessions(now: number): void {
    for (const [key, record] of this.#sessions) {
      if (now >= record.session.expiresAt + OTP_WINDOW_MS) this.#sessions.delete(key);
    }
  }

  #activeSessionCount(now: number): number {
    let active = 0;
    for (const record of this.#sessions.values()) {
      if (!record.lifetime.signal.aborted && record.session.expiresAt > now) active++;
    }
    return active;
  }

  #localRecord(token: string): LocalGrant | undefined {
    return opaque.test(token) ? this.#sessions.get(tokenKey(token)) : undefined;
  }

  #displayField(value: unknown, max: number): boolean {
    return value === null || typeof value === "string" && value.length <= max;
  }

  async #authRequest(
    step: "otp-request" | "otp-verify", path: string, body: unknown, signal: AbortSignal
  ): Promise<{ value: unknown; elapsedMs: number } | undefined> {
    return coreDeadline(5000, signal, async (deadline) => {
      const response = await requestCore(this.#transport, this.#origin, path, body, undefined, deadline, step);
      if (response.status === 200) return { value: response.value, elapsedMs: response.elapsedMs };
      if ([400, 401, 403, 404].includes(response.status)) return undefined;
      throw new CoreReadError(response.status === 429 ? "CORE_AUTH_RATE_LIMITED" : "CORE_AUTH_UNAVAILABLE", {
        step,
        upstreamStatus: response.status,
        elapsedMs: response.elapsedMs,
        reason: response.status === 429 ? "rate-limited" : "http-status"
      });
    }, step);
  }
}
