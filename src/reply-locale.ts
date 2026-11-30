export type ReplyLocale = "ar-EG" | "en";

/** Select the reply language locally. A bare catalog acronym carries no language by itself. */
export function replyLocale(message: unknown, requested?: unknown, fallback: ReplyLocale = "ar-EG"): ReplyLocale {
  if (requested === "ar-EG" || requested === "en") return requested;
  if (typeof message !== "string") return fallback;
  if (/\p{Script=Arabic}/u.test(message)) return "ar-EG";
  const words = message.replace(/\b(?:MRI|CBC|X[ -]?RAY)\b/giu, "");
  return /[a-z]/iu.test(words) ? "en" : fallback;
}

export const replyCopy = {
  otherAccount: { "ar-EG": "أقدر أراجع تغطية حسابك التجريبي الحالي بس. صاحب الحساب التاني يقدر يسأل من جلسته بعد التحقق.", en: "I can check coverage for your current demo account only. The other account holder can ask from their own verified session." },
  unsupported: { "ar-EG": "الخدمة دي مش ضمن الخدمات اللي أقدر أراجعها في الديمو. ده ما يحددش إذا كانت وثيقتك بتغطيها. اسأل خدمة العملاء عن الخدمة دي.", en: "This service is outside the demo catalog. That does not determine whether your policy covers it. Ask customer service about this service." },
  clarifyService: { "ar-EG": "ممكن تقول اسم الفحص اللي الدكتور طلبه أو توصف بيتعمل إزاي؟", en: "What test did your doctor request? You can also describe how it is done." },
  contact: { "ar-EG": "رقم خدمة العملاء مش متاح عندي في الشات، والتحويل لموظف مش متاح هنا. راجع بيانات التواصل في وثيقة التأمين أو على كارت التأمين لو مكتوبة عليه. لو بتسأل عن فحص، اسألهم عن تغطيته وهل محتاج موافقة مسبقة.", en: "The customer service number is unavailable in this chat, and I can't transfer you to an agent. Check the contact details in your insurance policy or on your insurance card if listed. For a test, ask whether it is covered and whether prior approval is required." },
  approvalAction: { "ar-EG": "إصدار الموافقة أو تعديل الوثيقة من اختصاص الجهة المختصة. أقدر أراجع شرط الموافقة في الوثيقة التجريبية لو عايز تستفسر عنه.", en: "Only the responsible team can issue an approval or change a policy. I can check whether the demo policy requires prior approval." },
  clarifyTier: { "ar-EG": "تقصد فئة وثيقة التأمين بتاعتك؟", en: "Are you asking about your insurance policy tier?" },
  tier: { "ar-EG": "فئة وثيقتك مش متاحة في الشات ده. تقدر تراجعها في وثيقتك أو مع خدمة العملاء.", en: "Your policy tier is unavailable in this chat. Check your insurance policy or ask customer service." },
  memberName: { "ar-EG": "اسمك المسجّل مش متاح في بيانات الشات ده.", en: "Your registered name is unavailable in this chat." },
  branch: { "ar-EG": "مواقع الفروع ومواعيد مقدمي الخدمة مش متاحة في الشات ده. تقدر تسأل خدمة العملاء عن أقرب فرع ليك أو عن المواعيد.", en: "Branch locations and provider hours are unavailable in this chat. Ask customer service about the nearest branch or its hours." },
  referralNote: { "ar-EG": "غياب النتيجة هنا ما يحددش اللي هتدفعه.", en: "An unavailable result does not tell you what you would pay." },
  capabilities: { "ar-EG": "أقدر أراجع تغطية فحص في وثيقتك التجريبية، وأقولك نسبة التحمل والحد المتبقي ولو محتاج موافقة مسبقة، حسب البيانات المتاحة.", en: "I can check test coverage under your demo policy and tell you the co-pay, remaining limit, and whether prior approval is required when those details are available." },
  outOfScope: { "ar-EG": "أقدر أساعدك في استفسارات التغطية ومعاني مصطلحات التأمين في الديمو. قول لي اسم الفحص أو المصطلح اللي حابب تعرف عنه.", en: "I can help with demo coverage questions and explain insurance terms. Tell me the test or term you want to ask about." },
  followUp: { "ar-EG": "بتسأل عن أنهي فحص؟ قول لي اسم الفحص عشان أراجع بياناته في وثيقتك التجريبية.", en: "Which test do you mean? Tell me its name so I can check your demo policy." },
  multiple: { "ar-EG": "خلّينا نراجع فحص واحد في كل مرة. تحب نبدأ بأنهي واحد؟", en: "Let's check one test at a time. Which one should we start with?" },
  retry: { "ar-EG": "البيانات مش متاحة دلوقتي، من فضلك حاول مرة تانية أو تواصل مع خدمة العملاء. (بيانات تجريبية)", en: "The data is temporarily unavailable. Try again or contact customer service. (Demo data)" },
  verify: { "ar-EG": "الجلسة غير صالحة. لازم تتحقق من هويتك الأول.", en: "This session is invalid. Verify your identity first." },
  verifyFirst: { "ar-EG": "لازم تتحقق من هويتك الأول قبل الاستفسار عن تغطيتك.", en: "Verify your identity before asking about your coverage." },
  invalidQuestion: { "ar-EG": "اكتب سؤال واضح عن الخدمة الطبية (حتى 500 حرف).", en: "Enter a question about the medical service, up to 500 characters." },
  busy: { "ar-EG": "استنى رد السؤال الحالي وبعدين ابعت سؤالك.", en: "Wait for the current reply before sending another question." },
  privateInput: { "ar-EG": "اكتب اسم الفحص أو سؤالك عن التأمين من غير أرقام العضوية أو بيانات التحقق.", en: "Ask about the test or coverage without including identifiers or verification details." },
  legacyOther: { "ar-EG": "تقدر تستفسر هنا عن تغطية حسابك التجريبي الحالي بس. لو سؤالك عن تغطيتك أنت، اسأل عن الخدمة اللي محتاجها.", en: "You can only check coverage for your own demo account here. If you are asking about your own coverage, name the service you need." },
  legacyClarify: { "ar-EG": "تقصد أي خدمة بالتحديد؟ حاليًا في التجربة بندعم الرنين المغناطيسي، صورة الدم الكاملة، والأشعة السينية.", en: "Which service do you mean? The demo supports MRI, complete blood count, and X-ray." },
  assistantUnavailable: { "ar-EG": "المساعد المحلي مش متاح دلوقتي. جرّب تبعت سؤالك بعد شوية.", en: "The assistant is temporarily unavailable. Try again in a moment." },
  ack: { "ar-EG": "تمام.", en: "Okay." },
} satisfies Record<string, Record<ReplyLocale, string>>;
