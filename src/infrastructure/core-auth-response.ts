import { CoreReadError, type CoreDiagnosticStep } from "../ports/core-member.ts";
import { isRecord } from "../record-validation.ts";
import { parseCoreUtc } from "./core-http.ts";

export function utcExpiry(
  value: unknown, now = Date.now(), step?: CoreDiagnosticStep, elapsedMs?: number
): number {
  const time = parseCoreUtc(value);
  if (!Number.isFinite(time)) {
    throw new CoreReadError("CORE_AUTH_UNAVAILABLE", step ? { step, upstreamStatus: 200, elapsedMs, reason: "field:expiresAtUtc" } : undefined);
  }
  if (time <= now) {
    throw new CoreReadError("CORE_AUTH_UNAVAILABLE", step ? { step, upstreamStatus: 200, elapsedMs, reason: "expired" } : undefined);
  }
  return time;
}

function optionalText(value: unknown, limit: number): boolean {
  return value === undefined || value === null || typeof value === "string" && value.length <= limit && !/[\p{Cc}\p{Cf}]/u.test(value);
}

export function coreSubject(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() && value.trim() === value && value.length <= 128 && !/[\p{Cc}\p{Cf}]/u.test(value)
    ? value : undefined;
}

export function decodeCoreAuth(
  value: unknown, expectedRole: "AiOrchestrator" | "Member", now = Date.now(),
  step: CoreDiagnosticStep = expectedRole === "AiOrchestrator" ? "staff-login" : "otp-verify",
  elapsedMs?: number
) {
  const fail = (reason: string) =>
    new CoreReadError("CORE_AUTH_UNAVAILABLE", { step, upstreamStatus: 200, elapsedMs, reason });
  if (!isRecord(value)) throw fail("not-object");
  if (value.role !== expectedRole) throw fail("field:role");
  if (typeof value.tokenType !== "string" || !/^Bearer$/i.test(value.tokenType)) throw fail("field:tokenType");
  if (typeof value.accessToken !== "string" || value.accessToken.length > 8192 ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value.accessToken)) {
    throw fail("field:accessToken");
  }
  if (!optionalText(value.displayName, 256)) throw fail("field:displayName");
  if (!optionalText(value.memberMaskedToken, 256)) throw fail("field:memberMaskedToken");
  const subject = coreSubject(value.subjectId);
  if (!subject) throw fail("field:subjectId");
  const tenant = value.tenantCode;
  if (!(tenant === null && expectedRole === "AiOrchestrator" ||
      typeof tenant === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(tenant))) {
    throw fail("field:tenantCode");
  }
  return {
    token: value.accessToken,
    expiresAt: utcExpiry(value.expiresAtUtc, now, step, elapsedMs),
    subject,
    tenantCode: tenant
  };
}
