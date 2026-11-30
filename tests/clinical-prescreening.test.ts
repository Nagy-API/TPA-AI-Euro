import assert from "node:assert/strict";
import { test } from "node:test";
import { createClinicalDemo } from "../src/clinical-prescreening/fixtures.ts";
import { FixtureSummaryProvider, OllamaSummaryProvider } from "../src/clinical-prescreening/providers.ts";
import type { ClinicalSummaryProvider } from "../src/clinical-prescreening/contract.ts";

const clock = () => Date.UTC(2026, 10, 29);
const fixture = new FixtureSummaryProvider();

test("English human review produces source-linked facts, missing fields and conflicts", async () => {
  const { workflow, reviewer, clinician, reviews, caseId } = await createClinicalDemo("en", clock);
  const snapshot = workflow.recordReview(reviewer, caseId, reviews);
  assert.equal(snapshot.schemaVersion, "0.1");
  assert.equal(snapshot.locale, "en");
  assert(snapshot.facts.some(fact => fact.value === "Demo imaging A" && fact.review.action === "confirmed"));
  const draft = await workflow.summarize(clinician, caseId, JSON.parse(JSON.stringify(snapshot)), fixture);
  assert(draft.statements.every(statement => statement.evidenceRefs.length > 0 && statement.factIds.length > 0));
  assert(draft.conflicts.some(conflict => conflict.field === "documentedConcern" && conflict.alternatives.length === 2));
  assert(!draft.statements.some(statement => statement.field === "documentedConcern"));
  assert.deepEqual(draft.missing, []);
  assert(draft.unresolved.some(item => item.field === "requestedService" && item.review.reason === "unreadable"));
  assert.equal(draft.status, "needs-clinician-review");
  assert.equal(draft.clinicalUsePermitted, false);
  assert.throws(() => workflow.acknowledgeDraft(reviewer, caseId, draft.id), { code: "ACCESS_DENIED" });
  const acknowledgement = workflow.acknowledgeDraft(clinician, caseId, draft.id);
  assert.equal(acknowledgement.action, "synthetic-review-acknowledged");
  assert.equal(acknowledgement.clinicalUsePermitted, false);
});

test("Arabic review corrects the wrong OCR diagnosis and restores a missing field", async () => {
  const { workflow, reviewer, clinician, reviews, caseId } = await createClinicalDemo("ar", clock);
  const packet = workflow.getReviewPacket(reviewer, caseId);
  const diagnosis = packet.find(item => item.field === "documentedConcern");
  assert.equal(diagnosis?.candidate.state, "present");
  assert.notEqual(diagnosis?.candidate.value, "ملاحظة تجريبية");
  const snapshot = workflow.recordReview(reviewer, caseId, reviews);
  assert(snapshot.facts.some(fact => fact.value === "ملاحظة تجريبية" && fact.review.action === "corrected"));
  assert.deepEqual(snapshot.unresolved, []);
  assert(snapshot.facts.some(fact => fact.value === "٢٠٢٦/١١/٠٢" && fact.review.action === "corrected"));
  const draft = await workflow.summarize(clinician, caseId, snapshot, fixture);
  assert.deepEqual(draft.missing, []);
  assert(draft.statements.some(fact => fact.value === "فحص تجريبي"));
  assert.equal(draft.locale, "ar");
});

test("rejects incomplete reviews, wrong evidence, raw OCR and impersonation", async () => {
  const { workflow, reviewer, clinician, outsider, adjacent, reviews, caseId } = await createClinicalDemo("ar", clock);
  assert.throws(() => workflow.getReviewPacket(outsider, caseId), { code: "ACCESS_DENIED" });
  assert.throws(() => workflow.getReviewPacket(adjacent, caseId), { code: "ACCESS_DENIED" });
  assert.throws(() => workflow.getReviewPacket({ ...reviewer }, caseId), { code: "ACCESS_DENIED" });
  assert.throws(() => workflow.recordReview(reviewer, caseId, reviews.slice(1)), { code: "INVALID_REVIEW" });
  const broken = reviews.map(item => item.action === "corrected" ? { ...item, evidenceId: "unregistered" } : item);
  assert.throws(() => workflow.recordReview(reviewer, caseId, broken), { code: "INVALID_EVIDENCE" });
  const snapshot = workflow.recordReview(reviewer, caseId, reviews);
  await assert.rejects(workflow.summarize(reviewer, caseId, snapshot, fixture), { code: "ACCESS_DENIED" });
  await assert.rejects(workflow.summarize(clinician, caseId, { sourceVerification: "ocr-transcript-only" }, fixture), { code: "INVALID_SNAPSHOT" });
  const tampered = structuredClone(snapshot);
  tampered.facts[0].evidence.attachment.sha256 = "0".repeat(64);
  await assert.rejects(workflow.summarize(clinician, caseId, tampered, fixture), { code: "INVALID_SNAPSHOT" });
});

test("a document flagged for embedded instructions cannot contribute facts", async () => {
  const { workflow, reviewer, clinician, reviews, caseId } = await createClinicalDemo("injection", clock);
  const accept = reviews.map(item => item.field === "documentedConcern" ?
    { sourceId: item.sourceId, field: item.field, action: "corrected", evidenceId: item.sourceId + ":documentedConcern" } : item);
  assert.throws(() => workflow.recordReview(reviewer, caseId, accept), { code: "QUARANTINED_SOURCE" });
  const snapshot = workflow.recordReview(reviewer, caseId, reviews);
  let calls = 0;
  const draft = await workflow.summarize(clinician, caseId, snapshot, {
    async propose() { calls++; return { orderedFactIds: [] }; }
  });
  assert.equal(calls, 0);
  assert.deepEqual(draft.statements, []);
  assert.deepEqual(draft.missing, ["documentDate", "documentedConcern", "requestedService"]);
  assert(!JSON.stringify(draft).includes("Injected"));
});

test("superseded, revoked and expired snapshots do not reach providers", async () => {
  let now = clock();
  const { workflow, reviewer, clinician, reviews, caseId } = await createClinicalDemo("ar", () => now);
  const old = workflow.recordReview(reviewer, caseId, reviews);
  const current = workflow.recordReview(reviewer, caseId, reviews);
  await assert.rejects(workflow.summarize(clinician, caseId, old, fixture), { code: "STALE_SNAPSHOT" });
  const draft = await workflow.summarize(clinician, caseId, current, fixture);
  workflow.revokeSnapshot(reviewer, caseId, current.id);
  await assert.rejects(workflow.summarize(clinician, caseId, current, fixture), { code: "REVOKED_SNAPSHOT" });
  assert.throws(() => workflow.acknowledgeDraft(clinician, caseId, draft.id), { code: "REVOKED_SNAPSHOT" });
  const fresh = workflow.recordReview(reviewer, caseId, reviews);
  now = fresh.expiresAt;
  await assert.rejects(workflow.summarize(clinician, caseId, fresh, fixture), { code: "STALE_SNAPSHOT" });
});

test("rejects fabricated, duplicated or omitted fact IDs and additional provider text", async () => {
  const { workflow, reviewer, clinician, reviews, caseId } = await createClinicalDemo("ar", clock);
  const snapshot = workflow.recordReview(reviewer, caseId, reviews);
  for (const propose of [
    async () => ({ orderedFactIds: ["invented"] }),
    async (input: Parameters<ClinicalSummaryProvider["propose"]>[0]) => ({ orderedFactIds: input.facts.map(() => input.facts[0].id) }),
    async () => ({ orderedFactIds: [] }),
    async (input: Parameters<ClinicalSummaryProvider["propose"]>[0]) => ({ orderedFactIds: input.facts.map(fact => fact.id), summary: "fabricated" })
  ]) {
    await assert.rejects(workflow.summarize(clinician, caseId, snapshot, { propose }), { code: "INVALID_PROVIDER_OUTPUT" });
  }
});

test("provider sees field IDs only, and failure, timeout and in-flight revocation fail closed", async () => {
  const { workflow, reviewer, clinician, reviews, caseId } = await createClinicalDemo("ar", clock, 25);
  const snapshot = workflow.recordReview(reviewer, caseId, reviews);
  await assert.rejects(workflow.summarize(clinician, caseId, snapshot, {
    async propose() { throw new Error("private upstream detail"); }
  }), { code: "PROVIDER_UNAVAILABLE", message: "PROVIDER_UNAVAILABLE" });
  await assert.rejects(workflow.summarize(clinician, caseId, snapshot, {
    async propose() { return new Promise(() => {}); }
  }), { code: "PROVIDER_TIMEOUT" });
  await assert.rejects(workflow.summarize(clinician, caseId, snapshot, {
    async propose(input) {
      assert.deepEqual(Object.keys(input).sort(), ["facts", "locale"]);
      for (const fact of input.facts) assert.deepEqual(Object.keys(fact).sort(), ["field", "id"]);
      workflow.revokeSnapshot(reviewer, caseId, snapshot.id);
      return { orderedFactIds: input.facts.map(fact => fact.id) };
    }
  }), { code: "REVOKED_SNAPSHOT" });
});

test("Ollama adapter uses fixed loopback and refuses an occupied runtime", async () => {
  const requests: string[] = [];
  const transport: typeof fetch = async (url, options) => {
    assert.equal(options?.redirect, "error");
    requests.push(String(url));
    const payload = String(url).endsWith("/api/tags") ?
      { models: [{ name: "qwen3:4b-instruct", details: { format: "gguf" }, size: 100, digest: "a".repeat(64) }] } :
      { models: [{ name: "unrelated" }] };
    return Response.json(payload);
  };
  const provider = new OllamaSummaryProvider(transport);
  await assert.rejects(provider.propose({ locale: "en", facts: [{ id: "f1", field: "requestedService" }] }, new AbortController().signal));
  assert.deepEqual(requests, ["http://127.0.0.1:11434/api/tags", "http://127.0.0.1:11434/api/ps"]);
});

test("simulated clinician acknowledgement is idempotent and superseded by a fresh review", async () => {
  let now = clock();
  const { workflow, reviewer, clinician, reviews, caseId } = await createClinicalDemo("ar", () => now);
  const snapshot = workflow.recordReview(reviewer, caseId, reviews);
  const draft = await workflow.summarize(clinician, caseId, snapshot, fixture);
  const first = workflow.acknowledgeDraft(clinician, caseId, draft.id);
  now++;
  assert.deepEqual(workflow.acknowledgeDraft(clinician, caseId, draft.id), first);
  workflow.recordReview(reviewer, caseId, reviews);
  assert.throws(() => workflow.acknowledgeDraft(clinician, caseId, draft.id), { code: "STALE_SNAPSHOT" });
});

test("optional Ollama adapter completes a synthetic summary over a bounded wire stub", async () => {
  const { workflow, reviewer, clinician, reviews, caseId } = await createClinicalDemo("ar", clock);
  const snapshot = workflow.recordReview(reviewer, caseId, reviews);
  const seen: string[] = [];
  const transport: typeof fetch = async (url, options) => {
    const path = new URL(String(url)).pathname;
    seen.push(path);
    assert.equal(new URL(String(url)).origin, "http://127.0.0.1:11434");
    assert.equal(options?.redirect, "error");
    if (path === "/api/tags") return Response.json({
      models: [{ name: "qwen3:4b-instruct", details: { format: "gguf" }, size: 100, digest: "a".repeat(64) }]
    });
    if (path === "/api/ps") return Response.json({ models: [] });
    assert.equal(path, "/api/generate");
    assert.equal(options?.method, "POST");
    const body = JSON.parse(String(options?.body));
    assert.equal(body.keep_alive, 0);
    assert.equal(body.model, "qwen3:4b-instruct");
    assert(!body.prompt.includes("ملاحظة تجريبية"));
    assert(!body.prompt.includes(caseId));
    assert(!("tools" in body));
    return Response.json({ model: "qwen3:4b-instruct", done: true, done_reason: "stop",
      response: JSON.stringify({ orderedFactIds: ["f3", "f2", "f1"] }) });
  };
  const draft = await workflow.summarize(clinician, caseId, snapshot, new OllamaSummaryProvider(transport));
  assert.deepEqual(seen, ["/api/tags", "/api/ps", "/api/generate"]);
  assert.equal(draft.statements[0].value, "فحص تجريبي");
  assert.equal(draft.statements[0].evidenceRefs[0].page, 1);
  assert.equal(draft.status, "needs-clinician-review");
});

test("a snapshot revoked before provider dispatch makes zero provider calls", async () => {
  const { workflow, reviewer, clinician, reviews, caseId } = await createClinicalDemo("ar", clock);
  const snapshot = workflow.recordReview(reviewer, caseId, reviews);
  let calls = 0;
  const pending = workflow.summarize(clinician, caseId, snapshot, {
    async propose(input) {
      calls++;
      return { orderedFactIds: input.facts.map(fact => fact.id) };
    }
  });
  workflow.revokeSnapshot(reviewer, caseId, snapshot.id);
  await assert.rejects(pending, { code: "REVOKED_SNAPSHOT" });
  assert.equal(calls, 0);
});
