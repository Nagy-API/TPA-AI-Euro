import type { VerifiedSession } from "../contracts.ts";

export type CoreOptionalCapabilities = Readonly<{ nearestProviders?: boolean; claimLookup?: boolean }>;

export const PROVIDER_TYPES = ["Hospital", "Lab", "RadiologyCenter", "Pharmacy", "Clinic"] as const;
export const CLAIM_STATUSES = ["Submitted", "UnderReview", "ApprovedForPayout", "Paid", "Rejected"] as const;

export type ProviderType = (typeof PROVIDER_TYPES)[number];
export type NearbyProvider = Readonly<{
  code: string | null;
  name: string | null;
  nameAr: string | null;
  type: ProviderType | null;
  distanceKm: number;
}>;
export type ClaimStatus = Readonly<{
  claimNumber: string;
  status: (typeof CLAIM_STATUSES)[number] | null;
  claimedAmount: number;
  approvedInsurerAmount: number | null;
  memberCopayAmount: number | null;
  createdAtUtc: string;
  reviewedAtUtc: string | null;
}>;

/** Server-only reads for a future trusted caller with an existing verified session. */
export interface CoreOptionalReads {
  findNearestProviders(session: VerifiedSession, query: unknown, signal?: AbortSignal): Promise<readonly NearbyProvider[]>;
  lookupClaim(session: VerifiedSession, claimNumber: unknown, signal?: AbortSignal): Promise<ClaimStatus>;
}
