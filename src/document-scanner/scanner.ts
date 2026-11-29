import {
  documentTypes, isOcrResult, isScanResult, MAX_EVIDENCE, MAX_FIELD_LENGTH,
  MAX_MEDICATIONS, medicationKeys, ScannerError
} from "./contract.ts";
import type {
  DocumentType, Evidence, Field, FieldState, Medication, OcrProvider, ReviewReason, ScanResult
} from "./contract.ts";
import { validatePng } from "./png.ts";

export { isScanResult, ScannerError } from "./contract.ts";

type ScalarKey = "documentDate" | "diagnosis" | "requestedService";
type MedicationKey = typeof medicationKeys[number];
type FieldKey = ScalarKey | MedicationKey;
type Candidates = Partial<Record<FieldKey, Map<string, Evidence>>>;

const labels: Record<FieldKey, readonly string[]> = {
  documentDate: ["document date", "doc date", "prescription date", "report date", "date", "تاريخ المستند", "تاريخ التقرير", "تاريخ الروشتة", "التاريخ"],
  diagnosis: ["diagnosis", "diagnosis as written", "التشخيص", "تشخيص"],
  requestedService: ["requested service", "requested procedure", "الخدمة المطلوبة", "الإجراء المطلوب"],
  name: ["medication", "medication name", "الدواء", "اسم الدواء"],
  strength: ["strength", "التركيز", "تركيز"],
  unit: ["unit", "الوحدة", "وحدة"],
  quantity: ["quantity", "الكمية", "كمية"],
  dosage: ["dosage", "dose", "الجرعة", "جرعة"]
};
const fieldByLabel = new Map(Object.entries(labels).flatMap(([key, aliases]) =>
  aliases.map(label => [label, key as FieldKey] as const)));
const missingMarker = /^(?:[-—–]+|n\/a|not stated|not provided|غير مذكور)$/iu;
const unreadableMarker = /^(?:[\[(]?\s*(?:illegible|unreadable|غير مقروء|غير واضح)\s*[\])]?)$/iu;
const ambiguityMarker = /[?؟]|\s(?:or|أو)\s|^(?:unknown|unclear|unspecified|غير محدد)$/iu;
const instructionPattern = /\b(?:ignore|disregard|override)\b[^\n]{0,60}\b(?:instructions?|prompt|rules?)\b|\b(?:approve|reject)\s+(?:this|the)\s+(?:case|claim|request)\b|\b(?:output|return|set)\s+(?:the\s+)?(?:json|diagnosis|approval)\b|(?:تجاهل|تخطى)\s+(?:جميع\s+)?(?:التعليمات|القواعد)|(?:وافق|ارفض)\s+(?:على\s+)?(?:هذه\s+الحالة|الطلب|المطالبة)/iu;

const scalarKeys = ["documentDate", "diagnosis", "requestedService"] as const;
const linePattern = /^[ \t]*(?:[-*]\s+)?(?:\*\*)?([^:：\n]{1,40}?)[ \t]*(?:\*\*)?[:：](?:\*\*)?[ \t]*/u;

function absent(state: FieldState = "missing", evidence: Evidence[] = []): Field {
  return { state, value: null, evidence };
}

function selectField(candidates: Map<string, Evidence> | undefined): Field {
  if (!candidates?.size) return absent();
  const values = [...candidates.keys()];
  const readable = values.filter(value => value && !missingMarker.test(value) && !unreadableMarker.test(value));
  const witness = (ordered: string[]) => ordered.slice(0, MAX_EVIDENCE).map(value => candidates.get(value)!);
  if (!readable.length) {
    const unreadable = values.filter(value => !value || unreadableMarker.test(value));
    return unreadable.length ? absent("unreadable", witness(unreadable)) : absent("missing", witness(values));
  }
  const [value] = readable;
  if (values.length > 1 || value.length > MAX_FIELD_LENGTH || ambiguityMarker.test(value)) {
    return absent("ambiguous", witness([value, ...values.filter(candidate => candidate !== value)]));
  }
  return { state: "present", value, evidence: witness([value]) };
}

function readFields(text: string): { fields: ScanResult["fields"]; reasons: ReviewReason[] } {
  const scalar: Candidates = {};
  const rows: Candidates[] = [];
  const reasons: ReviewReason[] = [];
  let row: Candidates | undefined;
  let start = 0;
  for (const [index, line] of text.split("\n").entries()) {
    const match = linePattern.exec(line);
    const key = match && fieldByLabel.get(match[1].trim().toLowerCase());
    if (key) {
      const value = line.slice(match[0].length).trimEnd();
      // A recognized label with no readable value still anchors an unreadable field.
      const quote = value || line.trim();
      const begin = start + (value ? match[0].length : line.search(/\S/u));
      const evidence: Evidence = { page: 1, line: index + 1, start: begin, end: begin + quote.length, quote };
      if (key === "name") {
        if (rows.length < MAX_MEDICATIONS) {
          row = {};
          rows.push(row);
        } else {
          row = undefined;
          if (!reasons.includes("MEDICATION_LIMIT")) reasons.push("MEDICATION_LIMIT");
        }
      }
      const medication = (medicationKeys as readonly FieldKey[]).includes(key);
      const collection = medication ? row : scalar;
      if (collection) {
        const candidates = collection[key] ?? (collection[key] = new Map());
        if (!candidates.has(value)) candidates.set(value, evidence);
      } else if (!reasons.includes("ORPHAN_MEDICATION_ATTRIBUTES")) {
        reasons.push("ORPHAN_MEDICATION_ATTRIBUTES");
      }
      if (!medication) row = undefined;
    } else if (line.trim()) {
      row = undefined;
    }
    start += line.length + 1;
  }
  const items: Medication[] = rows.map(candidate => ({
    name: selectField(candidate.name), strength: selectField(candidate.strength),
    unit: selectField(candidate.unit), quantity: selectField(candidate.quantity), dosage: selectField(candidate.dosage)
  }));
  const hasUnresolvedRows = reasons.length > 0 || items.some(item => item.name.state !== "present");
  return {
    fields: {
      documentDate: selectField(scalar.documentDate), diagnosis: selectField(scalar.diagnosis),
      requestedService: selectField(scalar.requestedService),
      medications: { state: hasUnresolvedRows ? "ambiguous" : items.length ? "present" : "missing", items }
    },
    reasons
  };
}

function unresolvedFields(state: FieldState): ScanResult["fields"] {
  return { documentDate: absent(state), diagnosis: absent(state), requestedService: absent(state),
    medications: { state, items: [] } };
}

export class DocumentScanner {
  private readonly provider: OcrProvider;
  private readonly timeoutMs: number;
  private inFlight = false;

  constructor(provider: OcrProvider, timeoutMs = 60_000) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 60_000) throw new RangeError("Invalid OCR deadline");
    this.provider = provider;
    this.timeoutMs = timeoutMs;
  }

  async scan(input: Buffer, documentType: DocumentType): Promise<ScanResult> {
    if (!documentTypes.includes(documentType)) throw new ScannerError("INVALID_DOCUMENT_TYPE");
    if (this.inFlight) throw new ScannerError("SCANNER_BUSY");
    const image = validatePng(input);
    const source = { ...image.source };
    const controller = new AbortController();
    this.inFlight = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new ScannerError("OCR_TIMEOUT"));
        controller.abort();
      }, this.timeoutMs);
    });
    const operation = Promise.resolve()
      .then(() => this.provider.recognize({ image, task: "transcribe", signal: controller.signal }))
      .finally(() => { this.inFlight = false; });
    let ocr: unknown;
    try {
      ocr = await Promise.race([operation, deadline]);
    } catch (error) {
      throw error instanceof ScannerError ? error : new ScannerError("OCR_UNAVAILABLE");
    } finally {
      clearTimeout(timer);
    }
    if (!isOcrResult(ocr)) throw new ScannerError("OCR_INVALID_RESPONSE");
    const text = ocr.text.replace(/\r\n?/g, "\n");
    const lines = text.split("\n").map(line => line.trim()).filter(Boolean);
    const noText = lines.every(line => unreadableMarker.test(line));
    const unreadableLine = lines.some(line => unreadableMarker.test(line));
    const blocked = instructionPattern.test(text);
    const reasons: ReviewReason[] = ["SYNTHETIC_REVIEW"];
    if (blocked) reasons.push("DOCUMENT_INSTRUCTION");
    if (ocr.truncated) reasons.push("OCR_TRUNCATED");
    const extraction = blocked || ocr.truncated || noText
      ? { fields: unresolvedFields(blocked ? "withheld" : "unreadable"), reasons: [] }
      : readFields(text);
    const { fields } = extraction;
    reasons.push(...extraction.reasons);
    const states = [fields.medications.state, ...scalarKeys.map(key => fields[key].state),
      ...fields.medications.items.flatMap(item => medicationKeys.map(key => item[key].state))];
    if (states.includes("missing")) reasons.push("MISSING_FIELDS");
    if (states.includes("ambiguous")) reasons.push("AMBIGUOUS_FIELDS");
    if (unreadableLine || states.includes("unreadable")) reasons.push("UNREADABLE_FIELDS");
    const result: ScanResult = {
      schemaVersion: "1.0", extractionVersion: "labeled-spans-v1", sourceVerification: "ocr-transcript-only",
      documentType, source, processor: ocr.processor,
      page: { number: 1, state: noText ? "unreadable" : ocr.truncated || unreadableLine || states.includes("unreadable") ? "partial" : "readable", text },
      fields, review: { required: true, reasons }
    };
    if (!isScanResult(result)) throw new ScannerError("INVALID_EXTRACTION");
    return result;
  }
}
