import { normalizeArabic } from "./coverage-input.ts";
import type { BenefitCategory, MemberPolicyField, MemberSubLimit } from "./ports/core-member.ts";

export type CategoryFocus = keyof Pick<MemberSubLimit, "subLimitAmount" | "usedAmount" | "remainingAmount"> | "summary" | "exclusion";
type PolicyField = Exclude<MemberPolicyField, "subLimits">;
export type MemberQuestion =
  | { kind: "fact"; field: PolicyField }
  | { kind: "unqualified-balance" }
  | { kind: "category"; category: BenefitCategory | undefined; focus: CategoryFocus }
  | { kind: "policy-validity" }
  | { kind: "navigation"; section: "claims" | "pre-approvals" | "providers" };

const FIELD_QUESTIONS: ReadonlyArray<readonly [PolicyField, readonly RegExp[]]> = [
  ["individualAnnualLimit", [
    /^(?:(?:what(?:'s| is)|how much is|show me|check) )?(?:my |the )?(?:individual )?annual (?:policy |insurance |coverage )?limit$/u,
    /^(?:كام |كم )?(?:الحد|حدي) (?:السنوي(?: الفردي)?|الفردي السنوي)(?: (?:بتاعي|لوثيقتي|للوثيقة))?(?: كام| قد ايه)?$/u
  ]],
  ["tierName", [
    /^(?:(?:what(?:'s| is)|show me|check) )?my (?:policy|insurance|plan) tier$/u,
    /^what(?:'s| is) the tier of my (?:policy|insurance plan)$/u,
    /^(?:what tier am i on|what tier do i have)$/u,
    /^(?:ايه )?فئ[هة] (?:وثيقتي|تاميني)(?: ايه| ايش)?$/u
  ]],
  ["policyNumber", [
    /^(?:(?:what(?:'s| is)|show me|check) )?(?:my |the )?policy number$/u,
    /^(?:ايه |ما )?رقم (?:وثيقتي|وثيقة التامين|الوثيقة بتاعتي|الوثيقة)(?: ايه| ايش)?$/u
  ]],
  ["networkName", [
    /^(?:(?:what(?:'s| is)|show me|check) )?(?:the name of )?(?:my |the )?(?:medical |provider |insurance )?network(?: name)?$/u,
    /^which (?:medical |provider |insurance )?network am i (?:in|on)$/u,
    /^(?:ايه |ما )?(?:اسم )?(?:الشبك[هة] الطبي[هة](?: بتاعتي)?|شبك[هة] التامين|شبكتي الطبي[هة])(?: ايه| ايش)?$/u
  ]],
  ["status", [
    /^(?:(?:what(?:'s| is)|show me|check) )?(?:my (?:(?:member|membership) )?|(?:member|membership) )status$/u,
    /^is my membership active$/u,
    /^(?:ايه |ما )?حال[هة] (?:عضويتي|حسابي|العضوي[هة])(?: ايه| ايش)?$/u,
    /^(?:هل )?عضويتي (?:نشط[هة]|ساري[هة])$/u
  ]],
  ["defaultCopayPercent", [
    /^(?:(?:what(?:'s| is)|how much is|show me|check) )?(?:my |the )?(?:(?:policy(?:'s)? )?default co[- ]?pay|policy co[- ]?pay default)(?: (?:rate|percentage|percent))?$/u,
    /^(?:كام |ايه )?نسب[هة] التحمل الافتراضي[هة](?: (?:لوثيقتي|للوثيق[هة]))?(?: كام| ايه)?$/u
  ]],
  ["policyExclusions", [
    /^(?:(?:what are|show me|list|check) )?(?:my |the )?(?:policy )?exclusions$/u,
    /^what(?:'s| is) excluded (?:under|from) my policy$/u,
    /^(?:ايه |ما هي )?(?:ال)?استثناءات (?:وثيقتي|الوثيق[هة]|التامين)(?: ايه| ايش)?$/u
  ]]
];

const INDIVIDUAL_BALANCE_SCOPE = /\b(?:individual|insurance)\b|(?<!\p{L})(?:الفردي|التاميني|التامين)(?!\p{L})/u;
const BALANCE_QUESTIONS = [
  /^(?:(?:what(?:'s| is)|show me|check|how much is|how much is left in) )?my (?:(?:individual|insurance) )?(?:remaining |current )?balance$/u,
  /^(?:how much (?:insurance )?balance do i have left|how much do i have left in my (?:insurance )?balance)$/u,
  /^(?:رصيدي(?: الفردي| التاميني)?(?: المتبقي)?|رصيد التامين بتاعي|الرصيد الفردي المتبقي)(?: كام| قد ايه)?$/u,
  /^(?:متبقي كام في|كام متبقي في|كم تبقى من) رصيدي(?: الفردي| التاميني)?$/u
];

export const CATEGORY_LABELS: Record<BenefitCategory, { en: string; ar: string; aliases: readonly string[] }> = {
  GeneralOutpatient: { en: "General outpatient", ar: "العيادات الخارجية", aliases: ["outpatient", "outpatient care", "كشف خارجي"] },
  InpatientSurgery: { en: "Inpatient surgery", ar: "جراحات الإقامة بالمستشفى", aliases: ["surgery", "الجراحة", "العمليات", "عمليات"] },
  LabsAndDiagnostics: { en: "Labs and diagnostics", ar: "التحاليل والتشخيص", aliases: ["lab", "labs", "تحاليل", "التحاليل"] },
  Radiology: { en: "Radiology", ar: "الأشعة", aliases: ["imaging", "اشعة"] },
  Dental: { en: "Dental", ar: "الأسنان", aliases: ["dentistry", "اسنان", "السنان"] },
  Optical: { en: "Optical", ar: "البصريات", aliases: ["vision", "بصريات", "النظارات", "نظارات"] },
  Maternity: { en: "Maternity", ar: "الأمومة", aliases: ["الحمل والولادة", "الحمل", "الولادة"] },
  ChronicAndPreExisting: { en: "Chronic and pre-existing conditions", ar: "الأمراض المزمنة والحالات السابقة", aliases: ["chronic", "chronic and pre-existing", "الامراض المزمنة", "مزمن"] },
  Medications: { en: "Medications", ar: "الأدوية", aliases: ["medication", "drugs", "ادوية"] },
  CosmeticExclusion: { en: "Cosmetic procedures", ar: "إجراءات التجميل", aliases: ["cosmetic", "التجميل", "تجميل"] }
};
const categoriesByLabel = new Map(Object.entries(CATEGORY_LABELS).flatMap(([category, { en, ar, aliases }]) =>
  [category, en, ar, ...aliases].map((label) => [normalizeArabic(label).toLowerCase(), category as BenefitCategory] as const)
));

const CATEGORY_QUESTIONS: ReadonlyArray<readonly [CategoryFocus, RegExp]> = [
  ["exclusion", /^(?:is|are) (.+?) excluded(?: (?:from|under) my policy)?$/u],
  ["exclusion", /^(?:هل )?(.+?) مستثن(?:[اأ]?[هة]|ي[هة]?|ى|ي|ين)(?: من (?:وثيقتي|التامين))?$/u],
  ["usedAmount", /^how much (?:have i used|did i use) (?:of|from) (?:my |the )?(.+?) sub[- ]?limit$/u],
  ["remainingAmount", /^(?:what(?:'s| is) left|how much is left) (?:of|in) (?:my |the )?(.+?) sub[- ]?limit$/u],
  ["usedAmount", /^(?:(?:what(?:'s| is)|show me) )?(?:my |the )?used (?:amount (?:of|from) )?(.+?) sub[- ]?limit$/u],
  ["remainingAmount", /^(?:(?:what(?:'s| is)|how much is|show me) )?(?:my |the )?remaining (.+?) sub[- ]?limit$/u],
  ["remainingAmount", /^(?:(?:what(?:'s| is)|how much is|show me) )?(?:my |the )?remaining sub[- ]?limit for (.+)$/u],
  ["summary", /^(?:show me|what are) (?:my |the )?sub[- ]?limit (?:details|balances) for (.+)$/u],
  ["subLimitAmount", /^(?:(?:what(?:'s| is)|how much is|show me|check) )?(?:my |the )?sub[- ]?limit for (.+)$/u],
  ["subLimitAmount", /^(?:(?:what(?:'s| is)|how much is|show me|check) )?(?:my |the )?(.+?) sub[- ]?limit$/u],
  ["usedAmount", /^(?:كام )?(?:المستخدم|المستهلك) من الحد الفرعي (?:لفئ[هة] |لل?)(.+?)(?: كام| قد ايه)?$/u],
  ["remainingAmount", /^(?:كام )?المتبقي من الحد الفرعي (?:لفئ[هة] |لل?)(.+?)(?: كام| قد ايه)?$/u],
  ["summary", /^تفاصيل الحد الفرعي (?:لفئ[هة] |لل?)(.+)$/u],
  ["subLimitAmount", /^(?:كام )?الحد الفرعي (?:لفئ[هة] |لل?)(.+?)(?: كام| قد ايه)?$/u]
];

export function memberQuestion(message: string): MemberQuestion | undefined {
  const text = normalizeArabic(message).toLowerCase().replace(/’/gu, "'").replace(/[؟?!.]+$/gu, "").trim()
    .replace(/\s+/gu, " ").replace(/^(?:طب |طيب |ممكن |عايز اعرف |عاوز اعرف )/u, "")
    .replace(/(?: لو سمحت| please)$/u, "");
  if (BALANCE_QUESTIONS.some((pattern) => pattern.test(text))) return INDIVIDUAL_BALANCE_SCOPE.test(text)
    ? { kind: "fact", field: "individualRemainingAmount" } : { kind: "unqualified-balance" };
  for (const [field, patterns] of FIELD_QUESTIONS) {
    if (patterns.some((pattern) => pattern.test(text))) return { kind: "fact", field };
  }
  for (const [focus, pattern] of CATEGORY_QUESTIONS) {
    const label = pattern.exec(text)?.[1];
    if (label) return { kind: "category", category: categoriesByLabel.get(label) ?? categoriesByLabel.get("ال" + label), focus };
  }
  if (/^(?:is my policy (?:still )?(?:active|valid)|(?:(?:what(?:'s| is)|check) )?(?:my |the )?policy (?:status|validity)|(?:هل )?وثيقتي (?:ساري[هة]|نشط[هة])|حال[هة] (?:وثيقتي|الوثيق[هة])(?: ايه)?)$/u.test(text)) {
    return { kind: "policy-validity" };
  }
  if (/\bclaims? (?:list|history|status)\b|\bclaims\b|(?:قائم[هة]|سجل|كل) (?:ال)?مطالبات|مطالباتي|حال[هة] المطالب[هة]/u.test(text)) {
    return { kind: "navigation", section: "claims" };
  }
  if (/\bpre[- ]?approvals? (?:list|history|status)\b|\bpre[- ]?approvals\b|(?:قائم[هة]|سجل|كل) (?:ال)?موافقات|حال[هة] الموافق[هة] المسبق[هة]/u.test(text)) {
    return { kind: "navigation", section: "pre-approvals" };
  }
  if (/\b(?:providers|provider director(?:y|ies)|(?:nearest|closest) (?:in-network )?(?:provider|hospital|clinic|lab|pharmacy))\b|\b(?:list of|all|browse|show me) (?:in-network )?(?:hospitals|clinics|labs|pharmacies)\b|\b(?:hospitals|clinics|labs|pharmacies) (?:are )?in (?:my|the) network\b|دليل مقدم[يى] الخدم[هة]|(?:اقرب|قائم[هة]|كل) (?:ال)?(?:مستشف[ىي]|عياد[هة]|معمل|صيدلي[هة]|مقدمي الخدم[هة])/u.test(text)) {
    return { kind: "navigation", section: "providers" };
  }
}
