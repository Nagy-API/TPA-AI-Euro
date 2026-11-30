export const clinicalFields = ["documentDate", "documentedConcern", "requestedService"] as const;
export type ClinicalField = typeof clinicalFields[number];
export type Locale = "en" | "ar";

export type Attachment = {
  id: string;
  version: 1;
  sha256: string;
  fixtureFile: string;
};

export type EvidenceRef = {
  id: string;
  attachment: Attachment;
  page: 1;
  region: string;
  quote: string;
};

export type ReviewAction =
  | { sourceId: string; field: ClinicalField; action: "confirmed" | "corrected"; evidenceId: string }
  | { sourceId: string; field: ClinicalField; action: "rejected"; reason: "missing" | "unreadable" | "unsafe" };

type ReviewRecord = { actorId: string; reviewedAt: number };
export type VerifiedFact = {
  id: string;
  field: ClinicalField;
  value: string;
  evidence: EvidenceRef;
  review: ReviewRecord & { action: "confirmed" | "corrected" };
};
export type UnresolvedField = {
  field: ClinicalField;
  sourceId: string;
  review: ReviewRecord & { action: "rejected"; reason: "missing" | "unreadable" | "unsafe" };
};

export type CaseSnapshot = {
  schemaVersion: "0.1";
  synthetic: true;
  id: string;
  tenantId: string;
  caseId: string;
  revision: number;
  locale: Locale;
  issuedAt: number;
  expiresAt: number;
  facts: VerifiedFact[];
  unresolved: UnresolvedField[];
};

export type SummaryStatement = {
  field: ClinicalField;
  value: string;
  factIds: string[];
  evidenceRefs: EvidenceRef[];
};

export type ClinicalSummaryDraft = {
  schemaVersion: "0.1";
  id: string;
  snapshotId: string;
  locale: Locale;
  statements: SummaryStatement[];
  missing: ClinicalField[];
  conflicts: { field: ClinicalField; alternatives: SummaryStatement[] }[];
  unresolved: UnresolvedField[];
  status: "needs-clinician-review";
  clinicalUsePermitted: false;
};

export type ClinicianAcknowledgement = {
  draftId: string;
  snapshotId: string;
  actorId: string;
  reviewedAt: number;
  action: "synthetic-review-acknowledged";
  clinicalUsePermitted: false;
};

export type SummaryInput = Readonly<{
  locale: Locale;
  facts: readonly Readonly<{ id: string; field: ClinicalField }>[];
}>;

export interface ClinicalSummaryProvider {
  propose(input: SummaryInput, signal: AbortSignal): Promise<unknown>;
}

export type DemoSession = Readonly<{ actorId: string }>;
export type DemoGrant = {
  session: DemoSession;
  tenantId: string;
  caseId: string;
  role: "reviewer" | "clinician";
};

export type ClinicalErrorCode =
  | "ACCESS_DENIED" | "INVALID_REVIEW" | "INVALID_EVIDENCE" | "QUARANTINED_SOURCE"
  | "INVALID_SNAPSHOT" | "STALE_SNAPSHOT" | "REVOKED_SNAPSHOT" | "INVALID_DRAFT"
  | "PROVIDER_UNAVAILABLE" | "PROVIDER_TIMEOUT" | "INVALID_PROVIDER_OUTPUT";

export class ClinicalError extends Error {
  readonly code: ClinicalErrorCode;

  constructor(code: ClinicalErrorCode) {
    super(code);
    this.code = code;
  }
}
