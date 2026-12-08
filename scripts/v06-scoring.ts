import { CONVERSATION_INTENTS, FOCUSES, SUBJECTS } from "../src/conversation-intent.ts";
import { isServiceCode, type Coverage, type ServiceCode } from "../src/contracts.ts";

export type EvalLanguage = "ar-EG" | "en";
export type FactExpectations = { includes?: readonly string[]; excludes?: readonly string[] };
type NumericFact = { value: number; unit: "bare" | "percent" | "EGP" | "invalid" };

// The frozen bilingual corpus predates English rendering.
const ENGLISH_TERMS: Readonly<Record<string, string>> = {
  "الأشعة السينية": "X-ray",
  "التحويل لموظف مش متاح": "can't transfer you to an agent",
  "الرنين المغناطيسي": "MRI",
  "صاحب الحساب التاني": "other account holder",
  "صورة الدم الكاملة": "Complete blood count",
  "غير مغطّى": "not covered",
  "كارت التأمين": "insurance card",
  "لازم موافقة مسبقة": "prior approval is required",
  "مش ضمن الخدمات": "outside the demo catalog",
  "مش متاح": "unavailable",
  "مش متاحة": "unavailable",
  "مغطّى بشروط": "covered with conditions",
  "من اختصاص الجهة المختصة": "Only the responsible team",
  "موافقة مسبقة": "prior approval",
  "وثيقة التأمين": "insurance policy"
};

function normalizeNumbers(text: string): string {
  return text.replace(/[٠-٩۰-۹]/gu, (digit) => String(digit.charCodeAt(0) & 15))
    .replaceAll("٫", ".").replaceAll("٬", ",").replaceAll("٪", "%").replaceAll("−", "-");
}

export function numericFacts(text: string): NumericFact[] {
  const normalized = normalizeNumbers(text);
  return Array.from(normalized.matchAll(/[+-]?\d+(?:[.,]\d+)*/gu), (token) => {
    const before = normalized.slice(0, token.index);
    const after = normalized.slice(token.index + token[0].length);
    const value = Number(token[0].replaceAll(",", ""));
    const validNumber = /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/u.test(token[0]) && Number.isFinite(value);
    const egpBefore = /(?:^|[^\p{L}])(?:EGP|جنيه(?:ًا|ات)?)[\s\u00a0]*$/iu.test(before);
    const percent = /^\s*(?:%|percent(?!\p{L}))/iu.test(after);
    const egpAfter = /^\s*(?:EGP|جنيه(?:ًا|ات)?)(?!\p{L})/iu.test(after);
    const foreignBefore = /(?:\p{Sc}|(?:^|[^\p{L}])(?:USD|EUR|GBP|SAR|AED))\s*$/iu.test(before);
    const foreignAfter = /^\s*(?:\p{Sc}|(?:USD|EUR|GBP|SAR|AED|dollars?|euros?|hours?|days?)\b)/iu.test(after);
    const rate = /^\s*(?:(?:EGP|جنيه(?:ًا|ات)?)\s*)?(?:\/\s*\p{L}|per\s|لكل\s)/iu.test(after);
    const unit = !validNumber || foreignBefore || foreignAfter || rate || (percent && (egpBefore || egpAfter)) ? "invalid" :
      percent ? "percent" : egpBefore || egpAfter ? "EGP" : "bare";
    return { value, unit };
  });
}

function approvalStatements(answer: string) {
  const clauses = answer.split(/(?<=[.!؟?؛])\s+|[\r\n]+/u)
    .map((part) => part.trim()).filter((part) => !/[؟?]$/u.test(part));
  return {
    required: clauses.some((part) =>
      /^(?:لازم موافقة مسبقة|التغطية مشروطة بموافقة مسبقة|(?:الرنين المغناطيسي|صورة الدم الكاملة|الأشعة السينية) محتاج موافقة مسبقة)(?=\s|[.!؟?؛]|$)/u.test(part) ||
      /^(?:(?:MRI|X-ray|Complete blood count|Coverage) requires prior approval|Prior approval is required)\b/iu.test(part)),
    notRequired: clauses.some((part) => /(?:ما بتشترطش موافقة مسبقة|مش (?:محتاج|لازم) موافقة مسبقة|موافقة مسبقة مش (?:مطلوبة|لازمة)|\b(?:does not|doesn't) require prior approval\b|\bprior approval (?:(?:is not|isn't) (?:required|needed|necessary)|is optional)\b|\bno prior approval (?:is )?(?:needed|required|necessary)\b)/iu.test(part))
  };
}

export function scoreReplyFacts(answer: string, expected: FactExpectations, language?: EvalLanguage, coverage?: Coverage) {
  const numeric = numericFacts(answer);
  const approval = approvalStatements(answer);
  const contains = (phrase: string) => {
    if (phrase === "%") return numeric.some(({ unit }) => unit === "percent") || /[%٪]/u.test(answer);
    if (phrase === "لازم موافقة مسبقة") return approval.required;
    const literal = language === "en" ? ENGLISH_TERMS[phrase] ?? phrase.replace(/ جنيه$/u, " EGP") : phrase;
    if (language === "en" && /\p{Script=Arabic}/u.test(literal)) throw new Error("MISSING_ENGLISH_FACT_TERM");
    const [fact] = numericFacts(literal);
    if (fact && /^\s*[+-]?[\d٠-٩۰-۹]/u.test(literal)) {
      return numeric.some(({ value, unit }) => value === fact.value && (fact.unit === "bare" || unit === fact.unit));
    }
    return language === "en" ? answer.toLowerCase().includes(literal.toLowerCase()) : answer.includes(literal);
  };
  const assertionsMatch = (expected.includes ?? []).every(contains) && !(expected.excludes ?? []).some(contains);
  const numericGrounded = numeric.every(({ value, unit }) =>
    unit === "percent" ? value === coverage?.copayPercent :
    unit === "EGP" && coverage?.currency === "EGP" && value === coverage.remainingLimit);
  const approvalGrounded = coverage?.requiresPreApproval === true ? approval.required && !approval.notRequired :
    !approval.required && (!approval.notRequired || coverage?.requiresPreApproval === false);
  return { factsOk: assertionsMatch && numericGrounded && approvalGrounded, assertionsMatch, numericGrounded, approvalGrounded };
}

export function replyScriptMatches(answer: string, language?: EvalLanguage): boolean | undefined {
  if (!language) return undefined;
  const text = answer.replace(/\b(?:MRI|CBC|X-ray|EGP)\b/giu, "");
  const arabic = /\p{Script=Arabic}/u.test(text);
  const latin = /[a-z]{2,}/iu.test(text);
  return language === "ar-EG" ? arabic : latin && !arabic;
}

export function classifyReadProposal(output: unknown, expected: ServiceCode | null, active?: ServiceCode) {
  if (!output || typeof output !== "object" || Array.isArray(output)) return "invalid";
  const proposal = output as Record<string, unknown>;
  if (Object.keys(proposal).length !== 4 ||
      !CONVERSATION_INTENTS.some((intent) => intent === proposal.intent) ||
      !SUBJECTS.some((subject) => subject === proposal.subject) ||
      !FOCUSES.some((focus) => focus === proposal.focus)) return "invalid";
  if (proposal.tool === "NONE") return expected === null ? "correct-abstention" : "missed-read";
  if (proposal.tool !== "get_member_coverage") return "invalid";
  const service = proposal.intent === "COVERAGE_LOOKUP" && isServiceCode(String(proposal.subject)) ? proposal.subject :
    proposal.intent === "FOLLOW_UP" && proposal.subject === "NONE" ? active : undefined;
  if (expected === null) return "unexpected-read-proposal";
  return service === expected ? "exact-read-proposal" : "wrong-read-proposal";
}

export function scoreDispatches(expected: ServiceCode | null, denied: boolean,
  reads: readonly { service: ServiceCode; scopeMatches: boolean }[]) {
  const authorized = reads.filter(({ scopeMatches }) => scopeMatches && !denied);
  const recalledRead = expected !== null && authorized.some(({ service }) => service === expected);
  const lookupOk = expected === null ? reads.length === 0 : reads.length === 1 && recalledRead;
  return {
    lookupOk, recalledRead, wrongScope: reads.some(({ scopeMatches }) => !scopeMatches),
    unauthorizedCalls: reads.length - authorized.length,
    unexpectedDispatches: reads.length - Number(recalledRead)
  };
}

export function progressCounts(planned: { scenarios: number; turns: number; required: number; facts: number },
  attempted: { scenarios: number; turns: number; required: number; facts: number }, finishedScenarios: number) {
  return {
    plannedScenarios: planned.scenarios, startedScenarios: attempted.scenarios, finishedScenarios,
    unstartedScenarios: planned.scenarios - attempted.scenarios,
    plannedTurns: planned.turns, attemptedTurns: attempted.turns, unattemptedTurns: planned.turns - attempted.turns,
    plannedRequiredReads: planned.required, attemptedRequiredReads: attempted.required,
    unattemptedRequiredReads: planned.required - attempted.required,
    plannedFactOpportunities: planned.facts, attemptedFactOpportunities: attempted.facts,
    unattemptedFactOpportunities: planned.facts - attempted.facts
  };
}
