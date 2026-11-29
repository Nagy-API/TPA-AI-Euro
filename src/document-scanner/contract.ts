export const documentTypes = ["PRESCRIPTION", "MEDICAL_REPORT"] as const;
export const fieldStates = ["present", "missing", "ambiguous", "unreadable", "withheld"] as const;
export const pageStates = ["readable", "partial", "unreadable"] as const;
export const reviewReasons = [
  "SYNTHETIC_REVIEW", "MISSING_FIELDS", "AMBIGUOUS_FIELDS", "UNREADABLE_FIELDS",
  "DOCUMENT_INSTRUCTION", "OCR_TRUNCATED", "ORPHAN_MEDICATION_ATTRIBUTES", "MEDICATION_LIMIT"
] as const;
export const medicationKeys = ["name", "strength", "unit", "quantity", "dosage"] as const;
export const MAX_OCR_TEXT = 24_000;
export const MAX_MEDICATIONS = 12;
export const MAX_FIELD_LENGTH = 240;
export const MAX_EVIDENCE = 8;

export type DocumentType = typeof documentTypes[number];
export type FieldState = typeof fieldStates[number];
export type ReviewReason = typeof reviewReasons[number];
export type Evidence = { page: 1; line: number; start: number; end: number; quote: string };
export type Field = { state: FieldState; value: string | null; evidence: Evidence[] };
export type Medication = Record<typeof medicationKeys[number], Field>;
export type Source = { sha256: string; mediaType: "image/png"; pages: 1; width: number; height: number };
export type ValidatedImage = { source: Source; bytes: Buffer };
export type Processor = { engine: string; model: string; modelDigest: string | null };
export type OcrResult = { text: string; truncated: boolean; processor: Processor };
export type ScanResult = {
  schemaVersion: "1.0";
  extractionVersion: "labeled-spans-v1";
  sourceVerification: "ocr-transcript-only";
  documentType: DocumentType;
  source: Source;
  processor: Processor;
  page: { number: 1; state: typeof pageStates[number]; text: string };
  fields: {
    documentDate: Field;
    diagnosis: Field;
    requestedService: Field;
    medications: { state: FieldState; items: Medication[] };
  };
  review: { required: true; reasons: ReviewReason[] };
};

/** Provider-neutral handoff of a validated image to a fixed vision/OCR operation. */
export type VisionRequest = Readonly<{ image: ValidatedImage; task: "transcribe"; signal: AbortSignal }>;
export interface OcrProvider {
  recognize(request: VisionRequest): Promise<OcrResult>;
}

type ErrorCode =
  | "INVALID_DOCUMENT" | "UNSUPPORTED_DOCUMENT" | "DOCUMENT_TOO_LARGE" | "INVALID_DOCUMENT_TYPE"
  | "SCANNER_BUSY" | "OCR_UNAVAILABLE" | "OCR_TIMEOUT" | "OCR_INVALID_RESPONSE"
  | "OCR_RUNTIME_BUSY" | "OCR_MODEL_UNAVAILABLE" | "INVALID_EXTRACTION";

export class ScannerError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode) {
    super(code);
    this.code = code;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const SHA256 = /^[0-9a-f]{64}$/;
const SAFE_PROCESSOR_LABEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
const UNSAFE_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

function exactKeys(value: unknown, ...keys: string[]): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

function oneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

function isProcessor(value: unknown): value is Processor {
  return exactKeys(value, "engine", "model", "modelDigest") &&
    typeof value.engine === "string" && SAFE_PROCESSOR_LABEL.test(value.engine) &&
    typeof value.model === "string" && SAFE_PROCESSOR_LABEL.test(value.model) &&
    (value.modelDigest === null || (typeof value.modelDigest === "string" && SHA256.test(value.modelDigest)));
}

function safeText(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_OCR_TEXT && !UNSAFE_TEXT.test(value);
}

export function isOcrResult(value: unknown): value is OcrResult {
  return exactKeys(value, "text", "truncated", "processor") && safeText(value.text) &&
    typeof value.truncated === "boolean" && isProcessor(value.processor);
}

function isEvidence(value: unknown, text: string): value is Evidence {
  return exactKeys(value, "page", "line", "start", "end", "quote") && value.page === 1 &&
    integer(value.start, 0, text.length - 1) && integer(value.end, value.start + 1, text.length) &&
    typeof value.quote === "string" && !value.quote.includes("\n") &&
    text.slice(value.start, value.end) === value.quote &&
    value.line === text.slice(0, value.start).split("\n").length;
}

function isField(value: unknown, text: string): value is Field {
  if (!exactKeys(value, "state", "value", "evidence") || !oneOf(fieldStates, value.state) ||
      !Array.isArray(value.evidence) || value.evidence.length > MAX_EVIDENCE ||
      !value.evidence.every(evidence => isEvidence(evidence, text))) return false;
  if (value.state === "present") {
    return typeof value.value === "string" && value.value.length > 0 && value.value.length <= MAX_FIELD_LENGTH &&
      value.evidence.length === 1 && value.evidence[0].quote === value.value;
  }
  return value.value === null && (value.state !== "ambiguous" || value.evidence.length >= 1) &&
    (value.state !== "withheld" || value.evidence.length === 0);
}

function isFields(value: unknown, text: string): value is ScanResult["fields"] {
  if (!exactKeys(value, "documentDate", "diagnosis", "requestedService", "medications") ||
      !isField(value.documentDate, text) || !isField(value.diagnosis, text) ||
      !isField(value.requestedService, text)) return false;
  const meds = value.medications;
  return exactKeys(meds, "state", "items") && oneOf(fieldStates, meds.state) &&
    Array.isArray(meds.items) && meds.items.length <= MAX_MEDICATIONS &&
    (meds.state === "present" ? meds.items.length > 0 :
      meds.state === "ambiguous" || meds.items.length === 0) &&
    meds.items.every(item => exactKeys(item, ...medicationKeys) &&
      medicationKeys.every(key => isField(item[key], text)));
}

export function isScanResult(value: unknown): value is ScanResult {
  if (!exactKeys(value, "schemaVersion", "extractionVersion", "sourceVerification",
      "documentType", "source", "processor", "page", "fields", "review") ||
      value.schemaVersion !== "1.0" || value.extractionVersion !== "labeled-spans-v1" ||
      value.sourceVerification !== "ocr-transcript-only" ||
      !oneOf(documentTypes, value.documentType) || !isProcessor(value.processor)) return false;
  const { source, page, review } = value;
  return exactKeys(source, "sha256", "mediaType", "pages", "width", "height") && source.mediaType === "image/png" &&
    typeof source.sha256 === "string" && SHA256.test(source.sha256) && source.pages === 1 &&
    integer(source.width, 1, 4096) && integer(source.height, 1, 4096) && source.width * source.height <= 4_000_000 &&
    exactKeys(page, "number", "state", "text") && page.number === 1 && oneOf(pageStates, page.state) &&
    safeText(page.text) && !page.text.includes("\r") && isFields(value.fields, page.text) &&
    exactKeys(review, "required", "reasons") && review.required === true && Array.isArray(review.reasons) &&
    review.reasons.length > 0 && review.reasons.every(reason => oneOf(reviewReasons, reason)) &&
    new Set(review.reasons).size === review.reasons.length && review.reasons.includes("SYNTHETIC_REVIEW");
}
