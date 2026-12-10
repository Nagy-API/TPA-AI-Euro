import { CATEGORY_LABELS, type CategoryFocus, type MemberQuestion } from "./core-member-questions.ts";
import type { CategoryEstimate, MemberPolicyFacts, MemberPolicyField, MemberStatus, MemberSubLimit, ServiceCoverage } from "./ports/core-member.ts";
import type { CoreReplyBlock } from "./core-reply-composer.ts";
import { replyCopy, type ReplyLocale } from "./reply-locale.ts";

const format = new Intl.NumberFormat("en-US", { maximumFractionDigits: 20 });
function number(value: number): string {
  const grouped = format.format(value);
  return Number(grouped.replaceAll(",", "")) === value ? grouped : String(value);
}
const yesNo = (value: boolean) => value ? "yes" : "no";
const money = (value: number, locale: ReplyLocale) => `${number(value)} ${locale === "en" ? "EGP" : "جنيه مصري"}`;
const STATUS_AR: Record<MemberStatus, string> = { Active: "نشطة", Suspended: "موقوفة", Expired: "منتهية", Cancelled: "ملغاة" };

type PolicyField = Exclude<MemberPolicyField, "subLimits">;
const policyReplies: { [F in PolicyField]: (value: MemberPolicyFacts[F], locale: ReplyLocale) => string } = {
  individualRemainingAmount: (value, locale) => locale === "en"
    ? `Your individual remaining balance for the annual policy period is ${money(value, locale)}.`
    : `رصيدك الفردي المتبقي خلال مدة الوثيقة السنوية ${money(value, locale)}.`,
  individualAnnualLimit: (value, locale) => locale === "en"
    ? `Your individual annual limit is ${money(value, locale)}.` : `الحد السنوي الفردي بتاعك ${money(value, locale)}.`,
  tierName: (value, locale) => locale === "en" ? `Your policy tier is ${value}.` : `فئة وثيقتك ${value}.`,
  policyNumber: (value, locale) => locale === "en" ? `Your policy number is ${value}.` : `رقم وثيقتك ${value}.`,
  networkName: (value, locale) => locale === "en" ? `Your medical network is ${value}.` : `اسم الشبكة الطبية بتاعتك ${value}.`,
  status: (value, locale) => locale === "en" ? `Your membership status is ${value.toLowerCase()}.` : `حالة عضويتك ${STATUS_AR[value]}.`,
  defaultCopayPercent: (value, locale) => locale === "en"
    ? `Your policy's default co-pay is ${number(value)}%. Individual services can have their own co-pay.`
    : `نسبة التحمل الافتراضية لوثيقتك ${number(value)}%. نسبة التحمل ممكن تختلف حسب الخدمة.`,
  policyExclusions: (value, locale) => {
    if (!value.length) return locale === "en" ? "There are no exclusions listed for your policy." : "مفيش استثناءات مدرجة لوثيقتك.";
    return locale === "en" ? `Your policy exclusions are ${value.join(" • ")}.` : `استثناءات وثيقتك هي ${value.join(" • ")}.`;
  }
};

export function renderPolicyFact<F extends PolicyField>(field: F, value: MemberPolicyFacts[F] | null, locale: ReplyLocale) {
  if (value === null) return {
    code: field === "tierName" ? "POLICY_TIER_UNAVAILABLE" : "MEMBER_POLICY_UNAVAILABLE",
    answer: field === "tierName" ? replyCopy.tier[locale] : locale === "en"
      ? "That policy or membership information is currently unavailable."
      : "المعلومة دي عن وثيقتك أو عضويتك مش متاحة دلوقتي."
  };
  const code = field === "tierName" ? "POLICY_TIER_RESULT" : field === "individualRemainingAmount"
    ? "MEMBER_BALANCE_RESULT" : "MEMBER_POLICY_RESULT";
  const conversational = typeof value !== "number" ? undefined : field === "individualRemainingAmount"
    ? locale === "en" ? `You have ${money(value, locale)} left in your individual balance for the annual policy period.` :
      `فاضل لك ${money(value, locale)} من رصيدك الفردي خلال مدة الوثيقة السنوية.`
    : field === "individualAnnualLimit"
      ? locale === "en" ? `The policy lists ${money(value, locale)} as your individual annual limit.` :
        `وثيقتك محددة لك ${money(value, locale)} كحد سنوي فردي.`
      : undefined;
  return { code, answer: policyReplies[field](value, locale), conversational };
}

export function renderMemberSubLimit(
  question: Extract<MemberQuestion, { kind: "category" }>, subLimits: readonly MemberSubLimit[] | null, locale: ReplyLocale
) {
  const en = locale === "en";
  if (!question.category) return {
    code: "MEMBER_CATEGORY_UNKNOWN",
    answer: en ? "Which benefit category do you mean? Try dental, optical, or radiology."
      : "تقصد أنهي فئة من التغطية؟ ممكن تسأل عن الأسنان أو البصريات أو الأشعة."
  };
  if (subLimits === null) return {
    code: "MEMBER_CATEGORY_UNAVAILABLE",
    answer: en ? "Category sub-limit information is currently unavailable." : "بيانات الحدود الفرعية للفئات مش متاحة دلوقتي."
  };
  if (!subLimits.length) return {
    code: "MEMBER_CATEGORY_NO_LIMITS",
    answer: en ? "Your policy tier has no configured category-specific sub-limits."
      : "فئة وثيقتك مفيهاش حدود فرعية محددة حسب الفئة."
  };
  const category = question.category;
  const label = CATEGORY_LABELS[category][en ? "en" : "ar"];
  const limit = subLimits.find((item) => item.category === category);
  if (!limit) return {
    code: "MEMBER_CATEGORY_UNAVAILABLE",
    answer: en ? `No sub-limit information is listed for ${label}.` : `مفيش بيانات عن الحد الفرعي لفئة ${label}.`
  };
  if (limit.isExcluded) return {
    code: "MEMBER_CATEGORY_RESULT",
    answer: en ? `The ${label.toLowerCase()} category is explicitly excluded under your policy tier.`
      : `فئة ${label} مستثناة صراحةً حسب فئة وثيقتك.`,
    conversational: en ? `Your policy tier specifically excludes ${label.toLowerCase()}.` :
      `فئة وثيقتك بتستثني ${label} صراحةً.`
  };
  if (limit.remainingAmount === 0 && (question.focus === "remainingAmount" || question.focus === "exclusion")) return {
    code: "MEMBER_CATEGORY_RESULT",
    answer: en ? `${label} is covered and its sub-limit has been exhausted (${money(0, locale)} remaining).`
      : `فئة ${label} مغطاة والحد الفرعي اتستهلك بالكامل (المتبقي ${money(0, locale)}).`,
    conversational: en ? `${label} is covered, but the sub-limit has been used up. You have ${money(0, locale)} left in that sub-limit.` :
      `فئة ${label} مغطاة، بس الحد الفرعي اتستهلك بالكامل وفاضل فيه ${money(0, locale)}.`
  };
  if (question.focus === "exclusion") return {
    code: "MEMBER_CATEGORY_RESULT",
    answer: en ? `Your policy tier lists ${label.toLowerCase()} as an included category.`
      : `${label} ضمن الفئات المدرجة في تغطية فئة وثيقتك.`
  };
  const labels: Record<Exclude<CategoryFocus, "summary" | "exclusion">, string> = en
    ? { subLimitAmount: "annual category sub-limit", usedAmount: "amount used", remainingAmount: "remaining amount" }
    : { subLimitAmount: "الحد الفرعي السنوي", usedAmount: "المبلغ المستخدم", remainingAmount: "المبلغ المتبقي" };
  const fields = question.focus === "summary" ? (["subLimitAmount", "usedAmount", "remainingAmount"] as const) : [question.focus];
  const facts = fields.map((field) => `${labels[field]}${en ? " is" : ""} ${money(limit[field], locale)}`).join(en ? ", " : "، ");
  const exhausted = limit.remainingAmount === 0 ? en
    ? " This category is covered and its sub-limit has been exhausted."
    : " الفئة دي مغطاة والحد الفرعي اتستهلك بالكامل." : "";
  return {
    code: "MEMBER_CATEGORY_RESULT", answer: (en ? `For ${label}, the ${facts}.` : `لفئة ${label}، ${facts}.`) + exhausted,
    conversational: (en ? `Here are the amounts listed for ${label}. The ${facts}.` :
      `بالنسبة لفئة ${label}، دي الأرقام المسجلة: ${facts}.`) + exhausted
  };
}

const PORTAL_SECTIONS = {
  claims: { en: "Claims", "ar-EG": "المطالبات" },
  "pre-approvals": { en: "Pre-approvals", "ar-EG": "الموافقات المسبقة" },
  providers: { en: "Provider Directory", "ar-EG": "دليل مقدمي الخدمة" }
} as const;

export function renderPortalNavigation(section: keyof typeof PORTAL_SECTIONS, locale: ReplyLocale) {
  const name = PORTAL_SECTIONS[section][locale];
  return { code: "PORTAL_NAVIGATION", answer: locale === "en"
    ? `Open ${name} in your insurer's app or member portal.` : `افتح قسم ${name} في تطبيق التأمين أو بوابة الأعضاء.`,
  conversational: locale === "en" ? `You can find ${name} in your insurer's app or member portal.` :
    `هتلاقي قسم ${name} في تطبيق التأمين أو بوابة الأعضاء.` };
}

export function renderCategoryEstimate(estimate: CategoryEstimate): string {
  const parts = [
    `${estimate.benefitCategory} category estimate for the supplied cost of ${money(estimate.estimatedCost, "en")}.`,
    `Eligible: ${yesNo(estimate.isEligible)}.`,
    `Covered at category level: ${yesNo(estimate.isCovered)}.`,
    `Prior approval required: ${yesNo(estimate.requiresPreApproval)}.`,
    `Copay: ${number(estimate.copayPercent)}%.`,
    `Member share: ${money(estimate.memberCopayAmount, "en")}.`,
    `Insurer share: ${money(estimate.insurerShareAmount, "en")}.`,
    `Individual remaining balance for the annual policy period before estimate: ${money(estimate.individualRemainingBefore, "en")}.`
  ];
  parts.push(estimate.subLimitRemainingBefore === null ? "No separate category sublimit applies."
    : `Sublimit before estimate: ${money(estimate.subLimitRemainingBefore, "en")}.`);
  parts.push("Service-specific coverage remains unconfirmed.");
  return parts.join(" ");
}

export function serviceCoverageReplyBlocks(coverage: ServiceCoverage, locale: ReplyLocale): readonly CoreReplyBlock[] {
  const { serviceName, isCoveredByPolicy, requiresPreApproval, copayPercent, individualRemainingAmount,
    categorySubLimitRemainingAmount, indicativeNetworkPriceEgp } = coverage;
  const arabic = locale === "ar-EG";
  const sublimit = categorySubLimitRemainingAmount === null
    ? (arabic ? "مفيش حد فرعي منفصل للفئة دي." : "No separate category sublimit applies.")
    : (arabic ? `الحد الفرعي المتبقي للفئة ${money(categorySubLimitRemainingAmount, locale)}.`
      : `Remaining category sublimit: ${money(categorySubLimitRemainingAmount, locale)}.`);
  const status: CoreReplyBlock = {
    id: "status",
    plain: arabic ? `${serviceName}: الخدمة ${isCoveredByPolicy ? "مغطّاة" : "غير مغطّاة"} حسب نتيجة الوثيقة.` :
      `${serviceName}: ${isCoveredByPolicy ? "Covered" : "Not covered"} according to the policy lookup.`,
    conversational: arabic ? `حسب نتيجة الوثيقة، خدمة ${serviceName} ${isCoveredByPolicy ? "متغطية" : "مش متغطية"}.` :
      `According to the policy lookup, ${serviceName} is ${isCoveredByPolicy ? "covered" : "not covered"}.`
  };
  const limit: CoreReplyBlock = { id: "sublimit", plain: sublimit };
  if (!isCoveredByPolicy) return [status, limit];

  const copay = `${number(copayPercent)}%`;
  const balance = money(individualRemainingAmount, locale);
  const facts: CoreReplyBlock[] = [
    status,
    {
      id: "copay", plain: arabic ? `نسبة تحمل الخدمة ${copay}.` : `Service copay: ${copay}.`,
      conversational: arabic ? `بالنسبة للخدمة دي، نسبة التحمل ${copay}.` : `The co-pay for this service is ${copay}.`
    },
    {
      id: "balance",
      plain: arabic ? `الرصيد الفردي المتبقي خلال مدة الوثيقة السنوية ${balance}.` :
        `Individual remaining balance for the annual policy period: ${balance}.`,
      conversational: arabic ? `فاضل لك ${balance} من رصيدك الفردي خلال مدة الوثيقة السنوية.` :
        `You have ${balance} left in your individual balance for the annual policy period.`
    },
    {
      id: "approval",
      plain: arabic
        ? requiresPreApproval ? "موافقة مسبقة مطلوبة قبل تقديم الخدمة." : "نتيجة الوثيقة لا تشترط موافقة مسبقة."
        : requiresPreApproval ? "Prior approval is required before receiving the service." : "The policy lookup does not require prior approval.",
      conversational: arabic
        ? requiresPreApproval ? "الخدمة دي لازم لها موافقة مسبقة قبل ما تتقدم." : "حسب نتيجة الوثيقة، الخدمة دي مش محتاجة موافقة مسبقة."
        : requiresPreApproval ? "You need prior approval before receiving this service." :
          "According to the policy lookup, you don't need prior approval for this service."
    },
    limit
  ];
  if (indicativeNetworkPriceEgp !== null) {
    facts.push({ id: "price", plain: arabic
      ? `السعر الاسترشادي داخل الشبكة ${money(indicativeNetworkPriceEgp, locale)}. راجع السعر الفعلي مع مقدم الخدمة.`
      : `Indicative network price: ${money(indicativeNetworkPriceEgp, locale)}. Confirm the actual price with the provider.` });
  }
  return facts;
}

export function renderServiceCoverage(coverage: ServiceCoverage, locale: ReplyLocale): string {
  return joinServiceCoverageBlocks(serviceCoverageReplyBlocks(coverage, locale), locale);
}

export function joinServiceCoverageBlocks(blocks: readonly CoreReplyBlock[], locale: ReplyLocale): string {
  const plain = blocks.map(({ plain }) => plain);
  if (locale === "ar-EG" && blocks[1]?.id === "copay" && blocks[2]?.id === "balance") {
    plain.splice(1, 2, `${plain[1].slice(0, -1)}، و${plain[2]}`);
  }
  return plain.join(" ");
}
