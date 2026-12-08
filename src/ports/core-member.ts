import type { TpaBackend, VerifiedSession } from "../contracts.ts";
import { isRecord } from "../record-validation.ts";

const BENEFIT_CATEGORIES = [
  "GeneralOutpatient", "InpatientSurgery", "LabsAndDiagnostics", "Radiology", "Dental",
  "Optical", "Maternity", "ChronicAndPreExisting", "Medications", "CosmeticExclusion"
] as const;

export type BenefitCategory = (typeof BENEFIT_CATEGORIES)[number];
export function isBenefitCategory(value: unknown): value is BenefitCategory {
  return BENEFIT_CATEGORIES.some((category) => category === value);
}

export type CategoryEstimateRequest = Readonly<{ benefitCategory: BenefitCategory; estimatedCost: number }>;
export type MemberContext = Readonly<{ individualRemainingAmount: number }>;
export const MEMBER_STATUSES = ["Active", "Suspended", "Expired", "Cancelled"] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];
export type MemberSubLimit = Readonly<{
  category: BenefitCategory;
  subLimitAmount: number;
  usedAmount: number;
  remainingAmount: number;
  isExcluded: boolean;
}>;
export type MemberPolicyFacts = Readonly<{
  status: MemberStatus;
  policyNumber: string;
  tierName: string;
  networkName: string;
  individualAnnualLimit: number;
  individualRemainingAmount: number;
  defaultCopayPercent: number;
  subLimits: readonly MemberSubLimit[];
  policyExclusions: readonly string[];
}>;
export type MemberPolicyField = keyof MemberPolicyFacts;
export type CategoryEstimate = CategoryEstimateRequest & Readonly<{
  isEligible: boolean;
  isCovered: boolean;
  requiresPreApproval: boolean;
  copayPercent: number;
  memberCopayAmount: number;
  insurerShareAmount: number;
  individualRemainingBefore: number;
  subLimitRemainingBefore: number | null;
}>;
export type ServiceCoverage = Readonly<{
  serviceCode: string;
  serviceName: string;
  isCoveredByPolicy: boolean;
  requiresPreApproval: boolean;
  copayPercent: number;
  insurerCoveragePercent: number;
  individualRemainingAmount: number;
  categorySubLimitRemainingAmount: number | null;
  indicativeNetworkPriceEgp: number | null;
}>;
export type CatalogService = Readonly<Pick<ServiceCoverage, "serviceCode" | "serviceName">>;
export type ServiceLookup =
  | Readonly<{ kind: "match"; coverage: ServiceCoverage }>
  | Readonly<{ kind: "ambiguous"; services: readonly CatalogService[] }>
  | Readonly<{ kind: "unknown" }>;

export interface CoreMemberBackend extends TpaBackend {
  sessionSignal?(session: VerifiedSession): AbortSignal | undefined;
  getMemberContext(session: VerifiedSession, signal?: AbortSignal): Promise<MemberContext>;
  getMemberPolicyFact<F extends MemberPolicyField>(session: VerifiedSession, field: F, signal?: AbortSignal): Promise<MemberPolicyFacts[F] | null>;
  estimateCategoryCoverage(session: VerifiedSession, estimate: CategoryEstimateRequest, signal?: AbortSignal): Promise<CategoryEstimate>;
  lookupServiceCoverage(session: VerifiedSession, query: string, signal?: AbortSignal, exact?: "exact-code"): Promise<ServiceLookup>;
  revokeSession(sessionToken: string): Promise<void>;
}

export type CoreMemberGrant = Readonly<{ verifiedCardNumber: string; tenantCode: string; signal: AbortSignal }>;

export type CoreOperation = "chat" | "context" | "coverage-estimate" | "logout" | "otp-request" | "otp-verify";
export type CoreDiagnosticStep =
  | "session-validation"
  | "staff-login"
  | "ais-issue"
  | "context"
  | "service-lookup"
  | "category-estimate"
  | "nearest-providers"
  | "claim-lookup"
  | "ais-revoke"
  | "otp-request"
  | "otp-verify"
  | "otp-preview";

export type CoreReadDiagnostic = Readonly<{
  step: CoreDiagnosticStep;
  upstreamStatus?: number | null;
  elapsedMs?: number;
  reason: string;
}>;

export type CoreReadEvent = Readonly<{ operation: CoreOperation; code: CoreReadCode }>;
export type CoreDiagnosticEvent = Readonly<{
  operation: CoreOperation;
  step: CoreDiagnosticStep;
  code: CoreReadCode;
  upstreamStatus: number | null;
  elapsedMs: number;
  reason: string;
}>;

/** A trusted server-side boundary. Keep a stable grant per verified session and invalidate it on revocation. */
export interface CoreMemberAuth {
  resolveSession(localToken: string): VerifiedSession | null;
  grantFor(session: VerifiedSession): CoreMemberGrant | null;
  revokeSession(localToken: string): VerifiedSession | null;
  releaseSession?(localToken: string): void;
}

export interface CoreMemberOtp {
  identify(input: unknown, signal: AbortSignal): Promise<{ challengeId: string }>;
  verify(challengeId: string, input: unknown, signal: AbortSignal): Promise<{ sessionToken: string; sessionExpiresAt: string } | null>;
}

export interface CoreServiceAuth {
  accessToken(signal: AbortSignal): Promise<string>;
  invalidate(token: string): void;
}

export type CoreReadCode = "VERIFICATION_REQUIRED" | "INVALID_ESTIMATE" | "UNSUPPORTED_SERVICE" |
  "CORE_UNAVAILABLE" | "INVALID_CORE_RESPONSE" | "CORE_TIMEOUT" | "CORE_CANCELLED" | "CORE_AUTH_UNAVAILABLE" |
  "INVALID_AUTH_REQUEST" | "CORE_AUTH_RATE_LIMITED" | "CAPABILITY_DISABLED" | "INVALID_PROVIDER_QUERY" |
  "INVALID_CLAIM_REFERENCE" | "CLAIM_UNAVAILABLE";

export class CoreReadError extends Error {
  declare readonly code: CoreReadCode;
  declare readonly diagnostic?: CoreReadDiagnostic;

  constructor(code: CoreReadCode, diagnostic?: CoreReadDiagnostic) {
    super(code);
    this.code = code;
    if (diagnostic) {
      Object.defineProperty(this, "diagnostic", {
        value: Object.freeze({ ...diagnostic }),
        enumerable: false
      });
    }
  }
}

export function coreDiagnosticEvent(
  operation: CoreOperation, fallbackStep: CoreDiagnosticStep, error: unknown, startedAt: number, code: CoreReadCode
): CoreDiagnosticEvent {
  const diagnostic = error instanceof CoreReadError ? error.diagnostic : undefined;
  return {
    operation,
    step: diagnostic?.step ?? fallbackStep,
    code,
    upstreamStatus: diagnostic?.upstreamStatus ?? null,
    elapsedMs: diagnostic?.elapsedMs ?? Math.max(0, Math.round(performance.now() - startedAt)),
    reason: diagnostic?.reason ?? (error instanceof CoreReadError ? code.toLowerCase() : "unexpected-error")
  };
}

export function parseCategoryEstimate(value: unknown): CategoryEstimateRequest {
  if (!isRecord(value) || Object.keys(value).length !== 2 ||
      !Object.hasOwn(value, "benefitCategory") || !Object.hasOwn(value, "estimatedCost") ||
      !isBenefitCategory(value.benefitCategory) ||
      typeof value.estimatedCost !== "number" || !Number.isFinite(value.estimatedCost) || value.estimatedCost <= 0) {
    throw new CoreReadError("INVALID_ESTIMATE");
  }
  return { benefitCategory: value.benefitCategory, estimatedCost: value.estimatedCost };
}
