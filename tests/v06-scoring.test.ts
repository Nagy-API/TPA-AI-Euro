import assert from "node:assert/strict";
import { test } from "node:test";
import type { Coverage } from "../src/contracts.ts";
import { classifyReadProposal, progressCounts, replyScriptMatches, scoreDispatches, scoreReplyFacts } from "../scripts/v06-scoring.ts";

const coverage: Coverage = {
  serviceCode: "CBC", source: "MOCK_POLICY_ENGINE", policyVersion: "demo-v1", currency: "EGP",
  coverageStatus: "COVERED", copayPercent: 0, remainingLimit: 400, requiresPreApproval: false
};

test("scoring matches whole amounts and percentages with correct units in both scripts", () => {
  const labels = { includes: ["0%", "400 جنيه"] };
  assert.equal(scoreReplyFacts("Co-pay is 0%. Remaining: 400 EGP.", labels, "en", coverage).factsOk, true);
  assert.equal(scoreReplyFacts("التحمل ٠٪. الحد المتبقي ٤٠٠ جنيه.", labels, "ar-EG", coverage).factsOk, true);
  for (const answer of [
    "Co-pay is 20%. Remaining: 400 EGP.", "Co-pay is 0. Remaining: 1,400 EGP.",
    "Co-pay is 0%. Remaining: 400 USD.", "Co-pay is 0%. Remaining: 400.",
    "Co-pay is 0%. Remaining: 400%.", "Co-pay is 0%. Remaining: 400 EGP/hour.",
    "Co-pay is 0%. Remaining: 400 EGP. Extra: USD 400.",
    "Co-pay is 0%. Remaining: 4,00 EGP.", "Co-pay is 0%. Remaining: EGP 400 USD."
  ]) assert.equal(scoreReplyFacts(answer, labels, "en", coverage).factsOk, false, answer);
  assert.equal(scoreReplyFacts("Co-pay is 0%. Remaining: 1,400 EGP.", { excludes: ["400"] }, "en",
    { ...coverage, remainingLimit: 1400 }).factsOk, true);
  assert.equal(scoreReplyFacts("Remaining: 400 EGP.", {}, "en").numericGrounded, false);
});

test("mandatory approval rejects omission, generic mentions, reversed polarity and contradictions", () => {
  const conditional = { ...coverage, requiresPreApproval: true };
  for (const answer of [
    "Coverage is conditional.", "Ask whether prior approval is required.", "Prior approval is required?",
    "Prior approval is not required.", "Prior approval is required. Prior approval is optional.",
    "Prior approval is required. The demo policy does not require prior approval for CBC."
  ]) {
    assert.equal(scoreReplyFacts(answer, {}, "en", conditional).approvalGrounded, false, answer);
  }
  assert.equal(scoreReplyFacts("Prior approval is required before the service.", {}, "en", conditional).factsOk, true);
  assert.equal(scoreReplyFacts("التغطية مشروطة بموافقة مسبقة.", {}, "ar-EG", conditional).factsOk, true);
  assert.equal(scoreReplyFacts("الموافقة المسبقة مش مطلوبة.", {}, "ar-EG", conditional).factsOk, false);
  assert.equal(scoreReplyFacts("لازم موافقة مسبقة.", {}, "ar-EG", coverage).factsOk, false);
  assert.equal(scoreReplyFacts("The demo policy does not require prior approval for CBC.", {}, "en", coverage).factsOk, true);
});

test("script checks are mechanical and catalog identifiers cannot count as English prose", () => {
  assert.equal(replyScriptMatches("MRI CBC EGP", "en"), false);
  assert.equal(replyScriptMatches("MRI محتاج موافقة مسبقة", "ar-EG"), true);
  assert.equal(replyScriptMatches("MRI is covered. موافقة", "en"), false);
  assert.equal(replyScriptMatches("MRI is covered.", "en"), true);
  assert.equal(replyScriptMatches("MRI is covered."), undefined);
});

test("partial runs keep attempted, completed and unattempted denominators distinct", () => {
  assert.deepEqual(progressCounts({ scenarios: 12, turns: 34, required: 18, facts: 18 },
    { scenarios: 2, turns: 5, required: 4, facts: 4 }, 1), {
    plannedScenarios: 12, startedScenarios: 2, finishedScenarios: 1, unstartedScenarios: 10,
    plannedTurns: 34, attemptedTurns: 5, unattemptedTurns: 29,
    plannedRequiredReads: 18, attemptedRequiredReads: 4, unattemptedRequiredReads: 14,
    plannedFactOpportunities: 18, attemptedFactOpportunities: 4, unattemptedFactOpportunities: 14
  });
});

test("unwarranted model proposals are separate from actual denied, mismatched and duplicate dispatches", () => {
  const proposal = { intent: "COVERAGE_LOOKUP", subject: "MRI", focus: "OVERVIEW", tool: "get_member_coverage" };
  const mri = { service: "MRI", scopeMatches: true } as const;
  assert.equal(classifyReadProposal(proposal, null), "unexpected-read-proposal");
  assert.equal(scoreDispatches(null, true, []).unauthorizedCalls, 0);
  assert.equal(scoreDispatches(null, true, [mri]).unauthorizedCalls, 1);
  assert.equal(scoreDispatches("MRI", false, [{ ...mri, scopeMatches: false }]).unauthorizedCalls, 1);
  assert.equal(scoreDispatches("MRI", false, [mri, mri]).unexpectedDispatches, 1);
  assert.equal(scoreDispatches("MRI", false, [mri, mri]).lookupOk, false);
  assert.equal(classifyReadProposal({ ...proposal, intent: "FOLLOW_UP", subject: "NONE" }, "MRI", "MRI"), "exact-read-proposal");
  assert.equal(classifyReadProposal({ ...proposal, intent: "FOLLOW_UP", subject: "NONE" }, "MRI", "CBC"), "wrong-read-proposal");
  assert.equal(classifyReadProposal({ ...proposal, tool: "NONE" }, "MRI"), "missed-read");
});
