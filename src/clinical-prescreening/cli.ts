import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { ClinicalError } from "./contract.ts";
import type { ReviewAction } from "./contract.ts";
import { createClinicalDemo } from "./fixtures.ts";
import { FixtureSummaryProvider, OllamaSummaryProvider } from "./providers.ts";
import type { ReviewSlot } from "./workflow.ts";

async function decide(prompt: ReturnType<typeof createInterface>, slot: ReviewSlot): Promise<ReviewAction> {
  const { source, field, candidate, evidence, quarantined } = slot;
  stdout.write("\n" + source.fixtureFile + " | " + field + "\n");
  stdout.write("OCR candidate: " + JSON.stringify(candidate) + "\n");
  if (evidence) stdout.write("Compare against page 1, " + evidence.region + ": " + evidence.quote + "\n");
  if (quarantined) stdout.write("Quarantined source. Record reject unsafe after review.\n");
  const answer = (await prompt.question("Action [confirm / correct / reject missing / reject unreadable / reject unsafe]: ")).trim();
  const target = { sourceId: source.id, field };
  if ((answer === "confirm" || answer === "correct") && evidence && !quarantined) {
    return { ...target, action: answer === "confirm" ? "confirmed" : "corrected", evidenceId: evidence.id };
  }
  const reason = answer.startsWith("reject ") ? answer.slice("reject ".length) : "";
  if (reason === "missing" || reason === "unreadable" || reason === "unsafe") {
    return { ...target, action: "rejected", reason };
  }
  throw new ClinicalError("INVALID_REVIEW");
}

const [optIn, demoCase, ...flags] = process.argv.slice(2);
if (process.env.NODE_ENV === "production" || optIn !== "--synthetic" ||
    (demoCase !== "en" && demoCase !== "ar" && demoCase !== "injection") ||
    flags.some(flag => flag !== "--interactive" && flag !== "--ollama") || new Set(flags).size !== flags.length ||
    (flags.includes("--interactive") && !stdin.isTTY)) {
  process.stderr.write("Usage: npm run demo:clinical -- --synthetic en|ar|injection [--interactive] [--ollama]\n");
  process.exitCode = 2;
} else {
  const interactive = flags.includes("--interactive");
  const prompt = interactive ? createInterface({ input: stdin, output: stdout }) : null;
  try {
    const { workflow, reviewer, clinician, caseId, reviews } = await createClinicalDemo(demoCase);
    const decisions = prompt ? [] : reviews;
    if (prompt) {
      for (const slot of workflow.getReviewPacket(reviewer, caseId)) decisions.push(await decide(prompt, slot));
    }
    const snapshot = workflow.recordReview(reviewer, caseId, decisions);
    const provider = flags.includes("--ollama") ? new OllamaSummaryProvider() : new FixtureSummaryProvider();
    const draft = await workflow.summarize(clinician, caseId, snapshot, provider);
    stdout.write(JSON.stringify({ mode: interactive ? "manual-synthetic-review" : "scripted-synthetic-review",
      snapshot, draft }, null, 2) + "\n");
    if (prompt && (await prompt.question("Record the simulated clinician's review of this draft? [yes/no]: ")).trim() === "yes") {
      stdout.write(JSON.stringify(workflow.acknowledgeDraft(clinician, caseId, draft.id), null, 2) + "\n");
    }
  } catch (error) {
    process.stderr.write(JSON.stringify({ code: error instanceof ClinicalError ? error.code : "CLINICAL_DEMO_FAILED" }) + "\n");
    process.exitCode = 1;
  } finally {
    prompt?.close();
  }
}
