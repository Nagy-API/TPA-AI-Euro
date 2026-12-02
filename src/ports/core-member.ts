import type { TpaBackend, VerifiedSession } from "../contracts.ts";
import { isRecord } from "../record-validation.ts";

const BENEFIT_CATEGORIES = [
  "GeneralOutpatient", "InpatientSurgery", "LabsAndDiagnostics", "Radiology", "Dental",
  "Optical", "Maternity", "ChronicAndPreExisting", "Medications", "CosmeticExclusion"
] as const;

type BenefitCategory = (typeof BENEFIT_CATEGORIES)[number];
export type CategoryEstimateRequest = Readonly<{ benefitCategory: BenefitCategory; estimatedCost: number }>;
export type MemberContext = Readonly<{ individualRemainingAmount: number }>;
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

export interface CoreMemberBackend extends TpaBackend {
  getMemberContext(session: VerifiedSession, signal?: AbortSignal): Promise<MemberContext>;
  estimateCategoryCoverage(session: VerifiedSession, estimate: CategoryEstimateRequest, signal?: AbortSignal): Promise<CategoryEstimate>;
  lookupServiceCoverage(session: VerifiedSession, query: string, signal?: AbortSignal): Promise<ServiceCoverage | null>;
  revokeSession(sessionToken: string): Promise<void>;
}

export type CoreMemberGrant = Readonly<{ verifiedCardNumber: string; tenantCode: string; signal: AbortSignal }>;

/** A trusted server-side boundary. Keep a stable grant per verified session and invalidate it on revocation. */
export interface CoreMemberAuth {
  resolveSession(localToken: string): VerifiedSession | null;
  grantFor(session: VerifiedSession): CoreMemberGrant | null;
  revokeSession(localToken: string): VerifiedSession | null;
}

export interface CoreServiceAuth {
  accessToken(signal: AbortSignal): Promise<string>;
  invalidate(token: string): void;
}

export type CoreReadCode = "VERIFICATION_REQUIRED" | "INVALID_ESTIMATE" | "UNSUPPORTED_SERVICE" |
  "CORE_UNAVAILABLE" | "INVALID_CORE_RESPONSE" | "CORE_TIMEOUT" | "CORE_CANCELLED" | "CORE_AUTH_UNAVAILABLE";

export class CoreReadError extends Error {
  declare readonly code: CoreReadCode;

  constructor(code: CoreReadCode) {
    super(code);
    this.code = code;
  }
}

export function parseCategoryEstimate(value: unknown): CategoryEstimateRequest {
  if (!isRecord(value) || Object.keys(value).length !== 2 ||
      !Object.hasOwn(value, "benefitCategory") || !Object.hasOwn(value, "estimatedCost") ||
      !BENEFIT_CATEGORIES.some((category) => category === value.benefitCategory) ||
      typeof value.estimatedCost !== "number" || !Number.isFinite(value.estimatedCost) || value.estimatedCost <= 0) {
    throw new CoreReadError("INVALID_ESTIMATE");
  }
  return { benefitCategory: value.benefitCategory as BenefitCategory, estimatedCost: value.estimatedCost };
}
