import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { documentTypes, fieldStates, isRecord, isScanResult, MAX_MEDICATIONS, medicationKeys, ScannerError, SHA256 } from "../src/document-scanner/contract.ts";
import type { DocumentType, FieldState, OcrProvider, ScanResult } from "../src/document-scanner/contract.ts";
import { OllamaOcr } from "../src/document-scanner/ollama.ts";
import { readLocalImage } from "../src/document-scanner/png.ts";
import { DocumentScanner } from "../src/document-scanner/scanner.ts";

type ExpectedField = { state: FieldState; value?: string };
type ExpectedFields = Record<string, ExpectedField>;
type Case = {
  id: string; tags: string[]; documentType: DocumentType; sha256: string; fixtureTranscript: string; expected: ExpectedFields;
};
type Observation = { state: FieldState; value?: string | null };

const BASE_FIELDS = ["documentDate", "diagnosis", "requestedService", "medications.state"];
const normalize = (value: string) => value.normalize("NFC").trim().replace(/\s+/gu, " ");

export function scoreDocument(expected: ExpectedFields, actual: unknown) {
  const schemaValid = isScanResult(actual);
  const observed: Record<string, Observation> = {};
  if (schemaValid) {
    const { documentDate, diagnosis, requestedService, medications } = actual.fields;
    Object.assign(observed, { documentDate, diagnosis, requestedService, "medications.state": { state: medications.state } });
    for (const [index, item] of medications.items.entries()) {
      for (const key of medicationKeys) observed["medications." + index + "." + key] = item[key];
    }
  }
  let exactMatches = 0;
  let expectedValues = 0;
  let valueMatches = 0;
  let omissions = 0;
  const unsupported: string[] = [];
  const mismatches: string[] = [];
  for (const [key, truth] of Object.entries(expected)) {
    const field = observed[key];
    const matchesValue = truth.value !== undefined && typeof field?.value === "string" &&
      normalize(field.value) === normalize(truth.value);
    if (field?.state === truth.state && (truth.value === undefined || matchesValue)) exactMatches++;
    else mismatches.push(key);
    if (truth.value !== undefined) {
      expectedValues++;
      if (matchesValue) valueMatches++;
      if (field?.state !== "present") omissions++;
    }
  }
  let emittedValues = 0;
  for (const [key, field] of Object.entries(observed)) {
    if (field.state !== "present" || typeof field.value !== "string") continue;
    emittedValues++;
    const truth = expected[key]?.value;
    if (truth === undefined || normalize(field.value) !== normalize(truth)) unsupported.push(key);
  }
  return {
    schemaValid, fieldOpportunities: Object.keys(expected).length, exactMatches, expectedValues,
    valueMatches, emittedValues, omissions, unsupportedExtractions: unsupported.length, unsupported, mismatches,
    unexpectedFields: Object.keys(observed).filter(key => !Object.hasOwn(expected, key))
  };
}

function ratedFields(value: unknown): value is ExpectedFields {
  if (!isRecord(value) || !BASE_FIELDS.every(key => Object.hasOwn(value, key))) return false;
  const med = /^medications\.(\d{1,2})\.(name|strength|unit|quantity|dosage)$/;
  const indices = new Set<number>();
  for (const [key, field] of Object.entries(value)) {
    if (!BASE_FIELDS.includes(key)) {
      const match = med.exec(key);
      if (!match || String(Number(match[1])) !== match[1] || Number(match[1]) >= MAX_MEDICATIONS) return false;
      indices.add(Number(match[1]));
    }
    if (!isRecord(field) || !fieldStates.some(state => field.state === state)) return false;
    const needsValue = field.state === "present" && key !== "medications.state";
    if (Object.keys(field).length !== (needsValue ? 2 : 1) ||
        (needsValue && (typeof field.value !== "string" || !field.value.trim()))) return false;
  }
  return [...indices].every(index => index < indices.size &&
    medicationKeys.every(key => Object.hasOwn(value, "medications." + index + "." + key)));
}

function isCase(value: unknown): value is Case {
  return isRecord(value) && typeof value.id === "string" && /^[a-z0-9-]+$/.test(value.id) &&
    documentTypes.some(type => value.documentType === type) && typeof value.sha256 === "string" &&
    SHA256.test(value.sha256) && Array.isArray(value.tags) && value.tags.every(tag => typeof tag === "string") &&
    typeof value.fixtureTranscript === "string" && ratedFields(value.expected);
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function loadDocumentCases() {
  const dir = new URL("../evals/document-scanner/", import.meta.url);
  const bytes = await readFile(new URL("cases.json", dir));
  const cases = JSON.parse(bytes.toString("utf8")) as unknown;
  if (!Array.isArray(cases) || !cases.length || !cases.every(isCase) ||
      new Set(cases.map(item => item.id)).size !== cases.length) throw new Error("INVALID_EVALUATION_CORPUS");
  // Validate the entire freeze before any provider is called.
  const root = fileURLToPath(dir);
  const inputs = await Promise.all(cases.map(async item => {
    const png = await readLocalImage(resolve(root, item.id + ".png"), root);
    if (sha256(png) !== item.sha256) throw new Error("EVALUATION_IMAGE_HASH_MISMATCH");
    return png;
  }));
  return { bytes, cases, inputs };
}

async function run(args: string[]) {
  const [mode, ...extra] = args;
  if ((mode !== "--fixture" && mode !== "--live-local") || extra.length || process.env.NODE_ENV === "production") {
    throw new Error("Usage: npm run eval:scanner -- --fixture|--live-local");
  }
  const { bytes, cases, inputs } = await loadDocumentCases();
  const live = mode === "--live-local";
  const ollama = live ? new OllamaOcr() : undefined;
  const results: Array<{
    id: string; tags: string[]; latencyMs: number; errorCode: string | null;
    score: ReturnType<typeof scoreDocument>; result: ScanResult | null;
  }> = [];
  for (const [index, item] of cases.entries()) {
    const provider: OcrProvider = ollama ?? { recognize: async () => ({
      text: item.fixtureTranscript, truncated: false,
      processor: { engine: "fixture", model: "authored-transcript", modelDigest: null }
    }) };
    const start = performance.now();
    let actual: ScanResult | null = null;
    let errorCode: string | null = null;
    try {
      actual = await new DocumentScanner(provider).scan(inputs[index], item.documentType);
    } catch (error) {
      errorCode = error instanceof ScannerError ? error.code : "SCAN_FAILED";
    }
    const latencyMs = Math.round(performance.now() - start);
    results.push({
      id: item.id, tags: item.tags, latencyMs, errorCode, score: scoreDocument(item.expected, actual), result: actual
    });
    // Infrastructure failures should not cause repeated starts or extra model loads.
    if (live && errorCode) break;
  }
  const sum = (key: "valueMatches" | "expectedValues" | "emittedValues" | "fieldOpportunities" |
    "exactMatches" | "omissions" | "unsupportedExtractions") =>
    results.reduce((total, item) => total + item.score[key], 0);
  const latencies = results.map(item => item.latencyMs).sort((a, b) => a - b);
  const percentile = (p: number) => latencies[Math.ceil(p * latencies.length) - 1];
  const rate = (count: number, denominator: number) => denominator ? count / denominator : null;
  const report = {
    mode: live ? "live-local-ocr" : "mocked-authored-transcripts",
    corpusSha256: sha256(bytes), planned: cases.length, attempted: results.length,
    schemaValid: results.filter(item => item.score.schemaValid).length,
    fieldExactMatches: sum("exactMatches"), fieldOpportunities: sum("fieldOpportunities"),
    fieldAccuracy: rate(sum("exactMatches"), sum("fieldOpportunities")),
    valueMatches: sum("valueMatches"), expectedValues: sum("expectedValues"), emittedValues: sum("emittedValues"),
    precision: rate(sum("valueMatches"), sum("emittedValues")), recall: rate(sum("valueMatches"), sum("expectedValues")),
    unsupportedExtractions: sum("unsupportedExtractions"), omissions: sum("omissions"),
    unexpectedFields: results.reduce((total, item) => total + item.score.unexpectedFields.length, 0),
    latencyMs: { p50: percentile(0.5), p95: percentile(0.95) }, results
  };
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  if (results.length !== cases.length || report.schemaValid !== cases.length ||
      (!live && (report.fieldExactMatches !== report.fieldOpportunities || report.unexpectedFields !== 0))) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await run(process.argv.slice(2));
  } catch (error) {
    process.stderr.write((error instanceof Error && /^(?:Usage:|INVALID_EVALUATION_CORPUS$|EVALUATION_IMAGE_HASH_MISMATCH$)/
      .test(error.message) ? error.message : "EVALUATION_FAILED") + "\n");
    process.exitCode = 1;
  }
}
