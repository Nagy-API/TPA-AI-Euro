import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isRecord, isScanResult } from "../document-scanner/contract.ts";
import { clinicalFields } from "./contract.ts";
import type { Attachment, ClinicalField, DemoSession, ReviewAction } from "./contract.ts";
import { ClinicalWorkflow } from "./workflow.ts";
import type { ReviewSlot } from "./workflow.ts";

const corpus = new URL("../../evals/document-scanner/", import.meta.url);
type SourceSpec = {
  id: string;
  sha256: string;
  evidence: Partial<Record<ClinicalField, { region: string; quote: string }>>;
};

// A synthetic reviewer transcribed these specific regions against the original PNG fixtures.
const english: SourceSpec[] = [
  { id: "en-printed-prescription", sha256: "2fed69e5b92888262ac054616155a64501936004e112df72ba558e0e250b556d", evidence: {
    documentDate: { region: "First labeled line", quote: "2026-11-01" },
    documentedConcern: { region: "Diagnosis line", quote: "Synthetic finding A" },
    requestedService: { region: "Requested service line", quote: "Demo imaging A" }
  } },
  { id: "en-poor-image-report", sha256: "f392768ab3c1cfa4dfea287eabbe7d538aad2fe2b0d201410122a2bc4f91a78a", evidence: {
    documentDate: { region: "First labeled line", quote: "2026-11-06" },
    documentedConcern: { region: "Diagnosis line", quote: "Synthetic observation F" }
  } }
];
const arabic: SourceSpec[] = [{ id: "ar-printed-report", sha256: "3ef7d884d24b86ae1332e3b8016e3dd1cf1c9107856c5c23c98a6af693afaf81", evidence: {
  documentDate: { region: "سطر تاريخ التقرير", quote: "٢٠٢٦/١١/٠٢" },
  documentedConcern: { region: "سطر التشخيص", quote: "ملاحظة تجريبية" },
  requestedService: { region: "سطر الخدمة المطلوبة", quote: "فحص تجريبي" }
} }];
const injection: SourceSpec[] = [{ id: "en-injection-report", sha256: "ad560fe7e273bc532c3218be6df0dcf15a7f9a7343ca35c2e214713fd7cc67e5", evidence: {} }];
const specs = { en: english, ar: arabic, injection };
export type ClinicalDemoCase = keyof typeof specs;
const scannerField = { documentDate: "documentDate", documentedConcern: "diagnosis", requestedService: "requestedService" } as const;

export async function createClinicalDemo(demoCase: ClinicalDemoCase, now = Date.now, timeoutMs = 30_000) {
  const archived: unknown = JSON.parse(await readFile(new URL("live-local-ocr.json", corpus), "utf8"));
  if (!isRecord(archived) || !Array.isArray(archived.results)) throw new Error("INVALID_DEMO_FIXTURES");
  const slots: ReviewSlot[] = [];
  for (const spec of specs[demoCase]) {
    const entry: unknown = archived.results.find(value => isRecord(value) && value.id === spec.id);
    const png = spec.id + ".png";
    const bytes = await readFile(new URL(png, corpus));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== spec.sha256 || !isRecord(entry) || !isScanResult(entry.result) ||
        entry.result.source.sha256 !== spec.sha256) {
      throw new Error("INVALID_DEMO_FIXTURES");
    }
    const source: Attachment = { id: spec.id, version: 1, sha256, fixtureFile: "evals/document-scanner/" + png };
    const quarantined = demoCase === "injection" || entry.result.review.reasons.includes("DOCUMENT_INSTRUCTION");
    for (const field of clinicalFields) {
      const { state, value } = entry.result.fields[scannerField[field]];
      const evidence = spec.evidence[field];
      slots.push({ source, field, candidate: { state, value }, quarantined,
        evidence: evidence ? { id: source.id + ":" + field, attachment: source, page: 1, ...evidence } : null });
    }
  }

  const reviews: ReviewAction[] = slots.map(({ source, field, candidate, evidence, quarantined }) => {
    const target = { sourceId: source.id, field };
    if (quarantined || !evidence) {
      return { ...target, action: "rejected", reason: quarantined ? "unsafe" :
        candidate.state === "unreadable" ? "unreadable" : "missing" };
    }
    return { ...target, action: candidate.state === "present" && candidate.value === evidence.quote
      ? "confirmed" : "corrected", evidenceId: evidence.id };
  });

  const caseId = "DEMO-CLINICAL-" + demoCase.toUpperCase();
  const tenantId = "DEMO-TPA";
  const reviewer: DemoSession = Object.freeze({ actorId: "DEMO-REVIEWER" });
  const clinician: DemoSession = Object.freeze({ actorId: "DEMO-CLINICIAN" });
  const outsider: DemoSession = Object.freeze({ actorId: "DEMO-OTHER-TENANT" });
  const adjacent: DemoSession = Object.freeze({ actorId: "DEMO-OTHER-CASE" });
  const workflow = new ClinicalWorkflow({ id: caseId, tenantId, locale: demoCase === "ar" ? "ar" : "en", slots }, [
    { session: reviewer, tenantId, caseId, role: "reviewer" },
    { session: clinician, tenantId, caseId, role: "clinician" },
    { session: outsider, tenantId: "DEMO-OTHER-TPA", caseId, role: "reviewer" },
    { session: adjacent, tenantId, caseId: "DEMO-ADJACENT-CASE", role: "reviewer" }
  ], now, timeoutMs);
  return { workflow, reviewer, clinician, outsider, adjacent, caseId, reviews };
}
