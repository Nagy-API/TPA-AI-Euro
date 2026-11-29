import { SERVICE_CATALOG, type ConversationIntent, type Focus, type TurnResolution } from "./conversation-intent.ts";
import type { Coverage } from "./contracts.ts";
import { replyCopy, type ReplyLocale } from "./reply-locale.ts";

const limitFormatter = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 21 });

function formatRemainingLimit(amount: number): string {
  return limitFormatter.format(amount);
}

export function explainConversation(purpose: Extract<TurnResolution, { action: "explain" }>["purpose"], locale: ReplyLocale) {
  if (purpose === "approval-action") return {
    code: "OUT_OF_SCOPE",
    answer: replyCopy.approvalAction[locale]
  };
  if (purpose === "unsupported") return { code: "UNSUPPORTED_SERVICE", answer: replyCopy.unsupported[locale] };
  if (purpose === "clarify-policy-tier") return {
    code: "CLARIFICATION_NEEDED", answer: replyCopy.clarifyTier[locale]
  };
  if (purpose === "policy-tier") return {
    code: "OUT_OF_SCOPE", answer: replyCopy.tier[locale]
  };
  if (purpose === "member-name") return {
    code: "OUT_OF_SCOPE", answer: replyCopy.memberName[locale]
  };
  if (purpose === "nearest-branch") return {
    code: "OUT_OF_SCOPE", answer: replyCopy.branch[locale]
  };
  return {
    code: "OUT_OF_SCOPE",
    answer: `${replyCopy.contact[locale]} ${replyCopy.referralNote[locale]}`
  };
}

export const FAQ_DEFINITIONS = {
  COPAY: { "ar-EG": "نسبة التحمل هي الجزء اللي عليك من تكلفة الخدمة المؤهلة للتغطية. النسبة بتختلف حسب الخدمة والوثيقة.", en: "The co-pay is your share of the eligible cost. The percentage depends on the service and policy." },
  LIMIT: { "ar-EG": "الحد المتبقي هو الجزء اللي لسه متاح من حد التغطية في الوثيقة. المبلغ اللي عليك بيتحدد من تكلفة الخدمة وشروط التغطية.", en: "The remaining limit is the part of your policy allowance still available. What you owe depends on the service cost and coverage terms." },
  PREAPPROVAL: { "ar-EG": "الموافقة المسبقة معناها إن الجهة المختصة لازم تراجع طلب الخدمة قبل تقديمها، حسب شروط الوثيقة.", en: "Prior approval means the responsible team must review the request before the service is provided, under the policy terms." }
};

export function conversationReply({ intent, subject }: ConversationIntent, locale: ReplyLocale) {
  switch (intent) {
    case "CAPABILITIES":
      return {
        code: intent,
        answer: subject === "SERVICES"
          ? locale === "en"
            ? `The demo can check ${Object.values(englishNames).join(", ")}. Each result depends on the current demo policy.`
            : `في الديمو أقدر أراجع ${Object.values(SERVICE_CATALOG).map(({ name }) => name).join("، ")}. نتيجة كل فحص بتعتمد على بيانات الوثيقة التجريبية.`
          : replyCopy.capabilities[locale]
      };
    case "FAQ":
      if (subject === "COPAY" || subject === "LIMIT" || subject === "PREAPPROVAL") {
        return { code: intent, answer: FAQ_DEFINITIONS[subject][locale] };
      }
      break;
    case "UNSUPPORTED_SERVICE":
      return { code: intent, answer: replyCopy.unsupported[locale] };
    case "OUT_OF_SCOPE":
      return { code: intent, answer: subject === "THIRD_PARTY" ? replyCopy.otherAccount[locale] :
        replyCopy.outOfScope[locale] };
    case "FOLLOW_UP":
      return { code: "CLARIFICATION_NEEDED", answer: replyCopy.followUp[locale] };
  }
  return { code: "CLARIFICATION_NEEDED", answer: subject === "MULTIPLE"
    ? replyCopy.multiple[locale] : replyCopy.clarifyService[locale] };
}

const englishNames = { MRI: "MRI", CBC: "Complete blood count", XRAY: "X-ray" };

export function serviceName(code: Coverage["serviceCode"], locale: ReplyLocale): string {
  return locale === "en" ? englishNames[code] : SERVICE_CATALOG[code].name;
}

export function formatFocusedCoverage(coverage: Coverage, focus: Focus, locale: ReplyLocale): string | undefined {
  const name = serviceName(coverage.serviceCode, locale);
  const en = locale === "en";
  const demo = en ? " (Demo data)" : " (بيانات تجريبية)";
  if (coverage.coverageStatus === "UNKNOWN") {
    return (en ? `Coverage data for ${name} is unavailable in this demo policy. Ask customer service about coverage.` :
      `بيانات تغطية ${name} مش متاحة في الديمو للوثيقة دي. اسأل خدمة العملاء عن التغطية.`) + demo;
  }
  if (coverage.coverageStatus === "NOT_COVERED" || focus === "OVERVIEW") return undefined;
  const conditions = focus !== "PREAPPROVAL" && coverage.requiresPreApproval === true
    ? en ? " Coverage requires prior approval from the responsible team before the service." :
      " التغطية مشروطة بموافقة مسبقة من الجهة المختصة قبل تقديم الخدمة."
    : coverage.coverageStatus === "COVERED_WITH_CONDITIONS" ? en ? " Coverage is conditional." : " التغطية مشروطة." : "";
  if (focus === "COPAY") {
    const answer = coverage.copayPercent === null
      ? en ? `The co-pay for ${name} is unavailable in the policy data.` : `نسبة التحمل لـ${name} مش متاحة في بيانات الوثيقة.`
      : en ? `The co-pay for ${name} is ${coverage.copayPercent}% of the eligible cost. The amount in EGP depends on the service price.` :
        `بالنسبة لـ${name}، نسبة التحمل ${coverage.copayPercent}% من التكلفة المؤهلة. المبلغ بالجنيه محتاج سعر الخدمة.`;
    return answer + conditions + demo;
  }
  if (focus === "LIMIT") {
    const answer = coverage.remainingLimit === null
      ? en ? `The remaining limit for ${name} is unavailable in the policy data.` : `الحد المتبقي لـ${name} مش متاح في بيانات الوثيقة.`
      : en ? `The remaining limit for ${name} is ${formatRemainingLimit(coverage.remainingLimit)} EGP.` :
        `الحد المتبقي لـ${name} هو ${formatRemainingLimit(coverage.remainingLimit)} جنيه.`;
    return answer + conditions + demo;
  }
  if (coverage.requiresPreApproval === null) return (en
    ? `The policy data does not say whether ${name} requires prior approval.`
    : `شرط الموافقة المسبقة لـ${name} مش معروف من بيانات الوثيقة.`) + conditions + demo;
  const answer = coverage.requiresPreApproval
    ? en ? `${name} requires prior approval from the responsible team before the service.` :
      `${name} محتاج موافقة مسبقة من الجهة المختصة قبل تقديم الخدمة.`
    : en ? `The demo policy does not require prior approval for ${name}.` :
      `الوثيقة التجريبية ما بتشترطش موافقة مسبقة لـ${name}.`;
  return answer + conditions + demo;
}

/** Both locales emit the same mandatory blocks from the same validated facts. */
export function coverageBlocks(coverage: Coverage, locale: ReplyLocale): Readonly<Record<string, string>> {
  const name = serviceName(coverage.serviceCode, locale);
  const en = locale === "en";
  if (coverage.coverageStatus === "UNKNOWN") return { answer: en
    ? `Coverage for ${name} cannot be determined from the current data. Contact customer service. (Demo data)`
    : `مش قادرين نحدد تغطية ${name} من البيانات الحالية. راجع خدمة العملاء. (بيانات تجريبية)` };
  if (coverage.coverageStatus === "NOT_COVERED") return { answer: en
    ? `${name} is not covered under the current demo policy. Contact customer service if you have questions. (Demo data)`
    : `${name} غير مغطّى حسب الوثيقة التجريبية الحالية. لو عندك استفسار راجع خدمة العملاء. (بيانات تجريبية)` };
  const conditional = coverage.coverageStatus === "COVERED_WITH_CONDITIONS";
  const blocks: Record<string, string> = { answer: en
    ? `${name} is covered${conditional ? " with conditions" : ""} under the demo policy.`
    : `${name} مغطّى${conditional ? " بشروط" : ""} حسب بيانات الوثيقة التجريبية.` };
  if (coverage.copayPercent !== null) blocks.copay = en ? `Co-pay: ${coverage.copayPercent}%.` : `نسبة التحمل: ${coverage.copayPercent}%.`;
  if (coverage.remainingLimit !== null) {
    const amount = formatRemainingLimit(coverage.remainingLimit);
    blocks.limit = en ? `Remaining limit: ${amount} EGP.` : `الحد المتبقي: ${amount} جنيه.`;
  }
  if (coverage.requiresPreApproval === true) blocks.preapproval = en
    ? "Prior approval is required from the responsible team before the service. This is not an approval decision."
    : "لازم موافقة مسبقة من المختص قبل تقديم الخدمة، وده مش قرار موافقة.";
  else if (coverage.requiresPreApproval === null) blocks.preapproval = en
    ? "The prior approval requirement is unknown. Contact customer service."
    : "حالة الموافقة المسبقة غير معروفة؛ راجع خدمة العملاء.";
  blocks.disclaimer = en ? "(Demo data only)" : "(بيانات تجريبية وليست تأكيد تغطية حقيقي)";
  return blocks;
}
