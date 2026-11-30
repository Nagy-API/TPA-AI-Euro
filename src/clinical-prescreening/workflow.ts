import { isDeepStrictEqual } from "node:util";
import { isRecord } from "../document-scanner/contract.ts";
import type { Field } from "../document-scanner/contract.ts";
import { ClinicalError, clinicalFields } from "./contract.ts";
import type {
  Attachment, CaseSnapshot, ClinicalField, ClinicalSummaryDraft, ClinicalSummaryProvider, ClinicianAcknowledgement,
  DemoGrant, DemoSession, EvidenceRef, Locale, SummaryStatement, UnresolvedField, VerifiedFact
} from "./contract.ts";

export type ReviewSlot = {
  source: Attachment;
  field: ClinicalField;
  candidate: Pick<Field, "state" | "value">;
  evidence: EvidenceRef | null;
  quarantined: boolean;
};

export type SyntheticCase = {
  id: string;
  tenantId: string;
  locale: Locale;
  slots: ReviewSlot[];
};

type CaseState = {
  definition: SyntheticCase;
  revision: number;
  snapshot?: CaseSnapshot;
  revoked: boolean;
  draftSequence: number;
  lastDraft?: ClinicalSummaryDraft;
  acknowledgement?: ClinicianAcknowledgement;
};

const SNAPSHOT_LIFETIME_MS = 15 * 60_000;
const normalized = (value: string) => value.normalize("NFC").trim().replace(/\s+/gu, " ");
const slotKey = (sourceId: string, field: string) => sourceId + ":" + field;

export class ClinicalWorkflow {
  #case: CaseState;
  #grants: Map<DemoSession, Omit<DemoGrant, "session"> & { actorId: string }>;
  #now: () => number;
  #timeoutMs: number;

  constructor(definition: SyntheticCase, grants: readonly DemoGrant[], now = Date.now, timeoutMs = 30_000) {
    this.#case = { definition: structuredClone(definition), revision: 0, revoked: false, draftSequence: 0 };
    this.#grants = new Map(grants.map(({ session, ...grant }) => [session, { ...grant, actorId: session.actorId }]));
    this.#now = now;
    this.#timeoutMs = timeoutMs;
  }

  getReviewPacket(session: DemoSession, caseId: string): ReviewSlot[] {
    this.#authorize(session, caseId, "reviewer");
    return structuredClone(this.#case.definition.slots);
  }

  recordReview(session: DemoSession, caseId: string, decisions: unknown): CaseSnapshot {
    const actorId = this.#authorize(session, caseId, "reviewer");
    const state = this.#case;
    const { slots, tenantId, locale } = state.definition;
    if (!Array.isArray(decisions) || decisions.length !== slots.length) throw new ClinicalError("INVALID_REVIEW");
    const bySlot = new Map<string, Record<string, unknown>>();
    for (const decision of decisions) {
      if (!isRecord(decision) || typeof decision.sourceId !== "string" || typeof decision.field !== "string" ||
          Object.keys(decision).length !== 4) throw new ClinicalError("INVALID_REVIEW");
      const key = slotKey(decision.sourceId, decision.field);
      if (bySlot.has(key)) throw new ClinicalError("INVALID_REVIEW");
      bySlot.set(key, decision);
    }

    const reviewedAt = this.#now();
    const facts: VerifiedFact[] = [];
    const unresolved: UnresolvedField[] = [];
    for (const slot of slots) {
      const sourceId = slot.source.id;
      const decision = bySlot.get(slotKey(sourceId, slot.field));
      if (!decision) throw new ClinicalError("INVALID_REVIEW");

      const { action, reason } = decision;
      if (slot.quarantined && (action !== "rejected" || reason !== "unsafe")) {
        throw new ClinicalError("QUARANTINED_SOURCE");
      }
      if (action === "rejected") {
        if (reason !== "missing" && reason !== "unreadable" && reason !== "unsafe") throw new ClinicalError("INVALID_REVIEW");
        unresolved.push({ field: slot.field, sourceId, review: { actorId, reviewedAt, action, reason } });
        continue;
      }
      if (action !== "confirmed" && action !== "corrected") throw new ClinicalError("INVALID_REVIEW");
      const evidence = slot.evidence;
      if (!evidence || decision.evidenceId !== evidence.id) throw new ClinicalError("INVALID_EVIDENCE");
      const matches = slot.candidate.state === "present" && slot.candidate.value === evidence.quote;
      if ((action === "confirmed") !== matches) throw new ClinicalError("INVALID_REVIEW");
      facts.push({ id: "f" + (facts.length + 1), field: slot.field, value: evidence.quote, evidence,
        review: { actorId, reviewedAt, action } });
    }

    const revision = state.revision + 1;
    const snapshot: CaseSnapshot = {
      schemaVersion: "0.1", synthetic: true, id: caseId + "@" + revision, tenantId, caseId, locale, revision,
      issuedAt: reviewedAt, expiresAt: reviewedAt + SNAPSHOT_LIFETIME_MS, facts, unresolved
    };
    state.snapshot = snapshot;
    state.revision = revision;
    state.revoked = false;
    return structuredClone(snapshot);
  }

  revokeSnapshot(session: DemoSession, caseId: string, snapshotId: string): void {
    this.#authorize(session, caseId, "reviewer");
    if (this.#case.snapshot?.id !== snapshotId) throw new ClinicalError("STALE_SNAPSHOT");
    this.#case.revoked = true;
  }

  async summarize(session: DemoSession, caseId: string, input: unknown,
    provider: ClinicalSummaryProvider): Promise<ClinicalSummaryDraft> {
    this.#authorize(session, caseId, "clinician");
    const snapshot = this.#current(input);
    const missing: ClinicalField[] = [];
    const conflicts: ClinicalSummaryDraft["conflicts"] = [];
    const statements: SummaryStatement[] = [];

    for (const field of clinicalFields) {
      const facts = snapshot.facts.filter(fact => fact.field === field);
      if (!facts.length) {
        missing.push(field);
        continue;
      }
      const byValue = new Map<string, VerifiedFact[]>();
      for (const fact of facts) {
        const value = normalized(fact.value);
        const group = byValue.get(value) ?? [];
        group.push(fact);
        byValue.set(value, group);
      }
      const alternatives = [...byValue.values()].map(group => ({
        field, value: group[0].value, factIds: group.map(fact => fact.id), evidenceRefs: group.map(fact => fact.evidence)
      }));
      // A date is attributed to its own document, so distinct document dates can coexist.
      if (field !== "documentDate" && alternatives.length > 1) conflicts.push({ field, alternatives });
      else statements.push(...alternatives);
    }

    const ordered = statements.length ? await this.#order(snapshot, statements, provider, session) : [];
    this.#authorize(session, caseId, "clinician");
    this.#current(snapshot);
    const draft: ClinicalSummaryDraft = {
      schemaVersion: "0.1", id: snapshot.id + "/draft-" + (++this.#case.draftSequence), snapshotId: snapshot.id,
      locale: snapshot.locale, statements: ordered, missing, conflicts, unresolved: snapshot.unresolved,
      status: "needs-clinician-review", clinicalUsePermitted: false
    };
    this.#case.lastDraft = draft;
    this.#case.acknowledgement = undefined;
    return structuredClone(draft);
  }

  acknowledgeDraft(session: DemoSession, caseId: string, draftId: string): ClinicianAcknowledgement {
    const actorId = this.#authorize(session, caseId, "clinician");
    const draft = this.#case.lastDraft;
    if (!draft || draft.id !== draftId) throw new ClinicalError("INVALID_DRAFT");
    const snapshot = this.#current(this.#case.snapshot);
    if (draft.snapshotId !== snapshot.id) throw new ClinicalError("STALE_SNAPSHOT");
    this.#case.acknowledgement ??= { draftId, snapshotId: snapshot.id, actorId, reviewedAt: this.#now(),
      action: "synthetic-review-acknowledged", clinicalUsePermitted: false };
    return { ...this.#case.acknowledgement };
  }

  #authorize(session: DemoSession, caseId: string, role: DemoGrant["role"]): string {
    const grant = this.#grants.get(session);
    const state = this.#case.definition;
    if (!grant || grant.role !== role || grant.caseId !== caseId || state.id !== caseId ||
        grant.tenantId !== state.tenantId) throw new ClinicalError("ACCESS_DENIED");
    return grant.actorId;
  }

  #current(input: unknown): CaseSnapshot {
    if (!isRecord(input) || input.schemaVersion !== "0.1" || input.synthetic !== true ||
        typeof input.revision !== "number" || !Number.isSafeInteger(input.revision) || input.revision <= 0 ||
        typeof input.id !== "string" || !Array.isArray(input.facts)) throw new ClinicalError("INVALID_SNAPSHOT");
    const snapshot = this.#case.snapshot;
    if (!snapshot) throw new ClinicalError("INVALID_SNAPSHOT");
    if (input.caseId === snapshot.caseId && input.tenantId === snapshot.tenantId &&
        input.revision < snapshot.revision && input.id === snapshot.caseId + "@" + input.revision) {
      throw new ClinicalError("STALE_SNAPSHOT");
    }
    if (!isDeepStrictEqual(input, snapshot)) throw new ClinicalError("INVALID_SNAPSHOT");
    if (this.#case.revoked) throw new ClinicalError("REVOKED_SNAPSHOT");
    if (snapshot.expiresAt <= this.#now()) throw new ClinicalError("STALE_SNAPSHOT");
    return snapshot;
  }

  async #order(snapshot: CaseSnapshot, statements: SummaryStatement[],
    provider: ClinicalSummaryProvider, session: DemoSession): Promise<SummaryStatement[]> {
    const byId = new Map(statements.map(statement => [statement.factIds[0], statement]));
    const facts = [...byId].map(([id, statement]) => ({ id, field: statement.field }));
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let response: unknown;
    try {
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new ClinicalError("PROVIDER_TIMEOUT"));
          controller.abort();
        }, this.#timeoutMs);
      });
      const operation = Promise.resolve().then(async () => {
        this.#authorize(session, snapshot.caseId, "clinician");
        this.#current(snapshot);
        try {
          return await provider.propose({ locale: snapshot.locale, facts }, controller.signal);
        } catch {
          throw new ClinicalError("PROVIDER_UNAVAILABLE");
        }
      });
      response = await Promise.race([operation, deadline]);
    } finally {
      clearTimeout(timer);
    }
    if (!isRecord(response) || Object.keys(response).length !== 1 || !Array.isArray(response.orderedFactIds) ||
        response.orderedFactIds.length !== byId.size || new Set(response.orderedFactIds).size !== byId.size) {
      throw new ClinicalError("INVALID_PROVIDER_OUTPUT");
    }
    return Array.from(response.orderedFactIds, (id: unknown) => {
      const statement = typeof id === "string" ? byId.get(id) : undefined;
      if (!statement) throw new ClinicalError("INVALID_PROVIDER_OUTPUT");
      return statement;
    });
  }
}
