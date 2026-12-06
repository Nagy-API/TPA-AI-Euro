import type { CategoryEstimate, ServiceCoverage } from "./ports/core-member.ts";
import type { ReplyLocale } from "./reply-locale.ts";

const format = new Intl.NumberFormat("en-US", { maximumFractionDigits: 20 });
function number(value: number): string {
  const grouped = format.format(value);
  return Number(grouped.replaceAll(",", "")) === value ? grouped : String(value);
}
const yesNo = (value: boolean) => value ? "yes" : "no";

export function renderIndividualBalance(balance: number, locale: ReplyLocale): string {
  return locale === "en" ? `Your individual remaining balance is ${number(balance)}.` : `رصيدك الفردي المتبقي ${number(balance)}.`;
}

export function renderPolicyTier(tier: string, locale: ReplyLocale): string {
  return locale === "en" ? `Your policy tier is ${tier}.` : `فئة وثيقتك ${tier}.`;
}

export function renderCategoryEstimate(estimate: CategoryEstimate): string {
  const parts = [
    `${estimate.benefitCategory} category estimate for the supplied cost of ${number(estimate.estimatedCost)}.`,
    `Eligible: ${yesNo(estimate.isEligible)}.`,
    `Covered at category level: ${yesNo(estimate.isCovered)}.`,
    `Prior approval required: ${yesNo(estimate.requiresPreApproval)}.`,
    `Copay: ${number(estimate.copayPercent)}%.`,
    `Member share: ${number(estimate.memberCopayAmount)}.`,
    `Insurer share: ${number(estimate.insurerShareAmount)}.`,
    `Individual balance before estimate: ${number(estimate.individualRemainingBefore)}.`
  ];
  if (estimate.subLimitRemainingBefore !== null) {
    parts.push(`Sublimit before estimate: ${number(estimate.subLimitRemainingBefore)}.`);
  }
  parts.push("Service-specific coverage remains unconfirmed.");
  return parts.join(" ");
}

export function renderServiceCoverage(coverage: ServiceCoverage, locale: ReplyLocale): string {
  const { serviceName, isCoveredByPolicy, requiresPreApproval, copayPercent, individualRemainingAmount,
    categorySubLimitRemainingAmount, indicativeNetworkPriceEgp } = coverage;
  const arabic = locale === "ar-EG";
  const sublimit = categorySubLimitRemainingAmount === null ? [] : [arabic
    ? `الحد الفرعي المتبقي للفئة ${number(categorySubLimitRemainingAmount)}.`
    : `Remaining category sublimit: ${number(categorySubLimitRemainingAmount)}.`];
  if (!isCoveredByPolicy) {
    const status = arabic ? `${serviceName}: الخدمة غير مغطّاة حسب نتيجة الوثيقة.` :
      `${serviceName}: Not covered according to the policy lookup.`;
    return [status, ...sublimit].join(" ");
  }
  const facts = arabic ? [
    `${serviceName}: الخدمة مغطّاة حسب نتيجة الوثيقة.`,
    `نسبة التحمل ${number(copayPercent)}%، والرصيد الفردي المتبقي ${number(individualRemainingAmount)}.`,
    requiresPreApproval ? "موافقة مسبقة مطلوبة قبل تقديم الخدمة." : "نتيجة الوثيقة لا تشترط موافقة مسبقة."
  ] : [
    `${serviceName}: Covered according to the policy lookup.`,
    `Copay: ${number(copayPercent)}%. Individual remaining balance: ${number(individualRemainingAmount)}.`,
    requiresPreApproval ? "Prior approval is required before receiving the service." : "The policy lookup does not require prior approval."
  ];
  facts.push(...sublimit);
  if (indicativeNetworkPriceEgp !== null) {
    facts.push(arabic
      ? `السعر الاسترشادي داخل الشبكة ${number(indicativeNetworkPriceEgp)} جنيه مصري. راجع السعر الفعلي مع مقدم الخدمة.`
      : `Indicative network price: ${number(indicativeNetworkPriceEgp)} EGP. Confirm the actual price with the provider.`);
  }
  return facts.join(" ");
}
