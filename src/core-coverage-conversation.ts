import { randomBytes } from "node:crypto";
import type { AssistantReply } from "./coverage-assistant.ts";
import { CoreReadError, type CatalogService, type CoreDiagnosticStep, type CoreMemberBackend, type CoreReadCode } from "./ports/core-member.ts";
import type { VerifiedSession } from "./contracts.ts";
import { isCoverageFollowUp } from "./coverage-conversation.ts";
import {
  asksDefinition, blocksConversationLookup, boundedBenefitFollowUp, explicitBenefitFocus, hasPrivateCoverageInput,
  inspectServiceSubject, isThirdPartyCoverage, nonCoveragePurpose, normalizeArabic, standaloneBenefitFocus
} from "./coverage-input.ts";
import { asksFaqContinuation, FAQ_EXAMPLES } from "./conversation-experiment.ts";
import type { BenefitTerm } from "./conversation-intent.ts";
import { FAQ_DEFINITIONS } from "./conversation-replies.ts";
import { memberQuestion, type MemberQuestion } from "./core-member-questions.ts";
import { joinServiceCoverageBlocks, renderMemberSubLimit, renderPolicyFact, renderPortalNavigation,
  serviceCoverageReplyBlocks } from "./core-member-replies.ts";
import type { CoreReplyBlock, CoreReplyBlockId, CoreReplyComposer, CoreReplyFocus } from "./core-reply-composer.ts";
import { replyCopy, type ReplyLocale } from "./reply-locale.ts";

const TOPIC_TTL_MS = 120_000;
const MAX_CHOICES = 6;
export type ServiceChoices = Readonly<{ id: string; expiresAt: number; services: readonly CatalogService[]; hasMore: boolean }>;
type State = { kind: "topic"; serviceCode: string; expiresAt: number } |
  { kind: "choices"; choices: ServiceChoices; expiresAt: number } |
  { kind: "faq"; term: BenefitTerm; expiresAt: number };
const FAQ_FOCUS = { COPAY: "faq-copay", LIMIT: "faq-limit", PREAPPROVAL: "faq-preapproval" } as const;
const BENEFIT_BLOCK = { COPAY: "copay", LIMIT: "balance", PREAPPROVAL: "approval", OVERVIEW: "status" } as const;
const ORDINALS = [
  /^(?:first|الاولى?|الاول)$/u, /^(?:second|التان[يىه]|الثان[يىه])$/u, /^(?:third|التالت[هة]?|الثالث[هة]?)$/u,
  /^(?:fourth|الرابع[هة]?)$/u, /^(?:fifth|الخامس[هة]?)$/u, /^(?:sixth|السادس[هة]?)$/u
];

function normalizedSelection(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[٠-٩۰-۹]/gu, (digit) => String(digit.charCodeAt(0) & 15))
    .replace(/[أإآ]/gu, "ا").replace(/[\u064b-\u065f\u0670]/gu, "").replace(/\s+/gu, " ").trim();
}

function selectionSubject(message: string): string {
  return normalizedSelection(message).replace(/[؟?!.]+$/gu, "").trim()
    .replace(/^(?:(?:i (?:want|choose|pick)|(?:i(?:'ll| will) )?(?:choose|select|pick)|go with|عايز|عاوز|اختار|اختيار|اختياري) )?/u, "")
    .replace(/(?: please| لو سمحت)$/u, "").trim();
}

function choiceNumber(subject: string): number | undefined {
  const label = subject.replace(/^(?:the |(?:option(?: number)?|number|(?:الخيار|الاختيار|اختيار)(?: رقم)?|رقم) )/u, "")
    .replace(/(?: one| option| اختيار| خيار)$/u, "");
  if (/^#?\d{1,2}$/u.test(label)) return Number(label.replace(/^#/u, ""));
  const ordinal = ORDINALS.findIndex((pattern) => pattern.test(label));
  return ordinal < 0 ? undefined : ordinal + 1;
}

function namedChoices(choices: ServiceChoices, subject: string): readonly CatalogService[] {
  return choices.services.filter(({ serviceCode, serviceName }) =>
    normalizedSelection(serviceCode) === subject || normalizedSelection(serviceName) === subject);
}

function offerChoices(choices: ServiceChoices, locale: ReplyLocale): AssistantReply {
  const prompt = locale === "en"
    ? "Which service do you mean? Choose an option or reply with its number or name."
    : "تقصد أنهي خدمة؟ اختار من القائمة أو اكتب رقم الاختيار أو اسم الخدمة.";
  const more = locale === "en" ? " Showing the first six matches. Enter a more specific name for other results."
    : " ظاهر أول ست نتايج. اكتب اسم أدق لو الخدمة المطلوبة مش موجودة.";
  return { status: 200, code: "SERVICE_CHOICES", answer: prompt + (choices.hasMore ? more : ""), choices };
}
const WRAPPERS = [
  /^(?:is|are) (.+?) (?:covered|included)(?: (?:by (?:my )?insurance|in my policy))?$/iu,
  /^(?:(?:does|will) (?:my )?insurance cover|(?:check|show me) (?:coverage|copay|preapproval) for|(?:what(?:'s| is) )?(?:the )?copay for) (.+)$/iu,
  /^(?:هل )?(.+?) (?:متغط[يىة]|مغط(?:اة|[يىةاه])|مشمول[ة]?|داخل الت[أا]مين)(?: (?:في|مع) الت[أا]مين)?$/u,
  /^(?:هل )?(?:الت[أا]مين|وثيقتي) (?:بيغطي|بتغطي|يغطي|تغطي) (.+)$/u,
  /^(?:نسبة التحمل|الحد المتبقي|الموافقة المسبقة) (?:لـ?|على)\s*(.+)$/u
];

function lookupQuery(message: string): string | undefined {
  const text = message.replace(/[؟?!.]+$/gu, "").trim().replace(/\s+/gu, " ");
  const candidate = WRAPPERS.map((pattern) => pattern.exec(text)?.[1]).find((value) => value !== undefined);
  const subject = candidate?.trim() ?? text;
  if (subject.length > 120 || subject.split(" ").length > 8 ||
      /\b(?:and|or|versus|vs|not)\b|(?:^|\s)(?:أو|او|و|مقابل|مش)(?:\s|$)/iu.test(subject) ||
      /[?/،,;:]/u.test(subject) || !/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} ()_-]*$/u.test(subject)) return undefined;
  if (!candidate && /\b(?:covered|coverage|insurance|pay|approve)\b|الت[أا]مين|موافق[ةه]|مغط/u.test(subject)) return undefined;
  return subject;
}

function definitionSubject(message: string, hasServiceContext: boolean): string | undefined {
  const text = normalizeArabic(message).trim().replace(/[؟?!.]+$/gu, "").trim().toLowerCase().replace(/\s+/gu, " ");
  const explicit = /^(?:what does (?:the )?(.+) mean|define (?:the )?(.+)|what is the definition of (?:the )?(.+))$/u.exec(text)
    ?.slice(1).find(Boolean) ?? /^(?:يعني ايه|ايه معنى|معنى|ما معنى|(?:ايه|ما) ه[وي]) (.+)$/u.exec(text)?.[1] ??
    /^what is an? (.+)$/u.exec(text)?.[1];
  if (explicit) return explicit;
  const general = /^what is (?:the )?(deductible|co[ -]?insurance|premium|policy limit|sub[ -]?limit|prior approval|pre[ -]?approval|prior authorization)$/u
    .exec(text)?.[1];
  if (general) return general;
  if (!hasServiceContext) return /^what is (?:the )?(co[ -]?pay|remaining limit)$/u.exec(text)?.[1];
}

function hasMultipleRequests(message: string): boolean {
  const clauses = message.split(/\s+(?:and|or|وكمان|و|أو|او)\s+|\s+و(?=الموافقات|المطالبات|مطالباتي)/iu);
  if (clauses.length < 2) return false;
  return clauses.filter((text) => {
    const clause = text.trim().replace(/[؟?!.،,]+$/gu, "").trimEnd();
    return memberQuestion(clause) || boundedBenefitFollowUp(clause) || boundedBenefitFollowUp("what is " + clause) ||
      /^(?:ال)?موافقات (?:ال)?مسبق[هة]$/u.test(normalizeArabic(clause)) ||
      inspectServiceSubject(clause).named.length > 0 || WRAPPERS.some((pattern) => pattern.test(clause));
  }).length > 1;
}

function memberReplyFocus(reply: AssistantReply, question: MemberQuestion): CoreReplyFocus {
  if (reply.code === "PORTAL_NAVIGATION") return "navigation";
  if (reply.code === "MEMBER_CATEGORY_UNKNOWN") return "clarification";
  if (reply.code.endsWith("_UNAVAILABLE") || reply.code === "MEMBER_CATEGORY_NO_LIMITS") return "unavailable";
  if (question.kind === "category") return "category";
  if (reply.code === "MEMBER_BALANCE_RESULT") return "balance";
  return "policy";
}

function memberReplyAlternative(code: string, locale: ReplyLocale): string | undefined {
  if (code === "MEMBER_POLICY_UNAVAILABLE") return locale === "en"
    ? "I don't have that detail about your policy or membership right now."
    : "المعلومة دي عن وثيقتك أو عضويتك مش عندي دلوقتي.";
  if (code === "POLICY_VALIDITY_UNAVAILABLE") return locale === "en"
    ? "I can't check whether the policy is active here. You'll find the policy details in the member portal."
    : "مش ظاهر لي هنا إذا كانت وثيقتك سارية. تقدر تراجع تفاصيلها في بوابة الأعضاء.";
  if (code === "MEMBER_CATEGORY_UNKNOWN") return locale === "en"
    ? "Which benefit category should I check? You can try dental, optical, or radiology."
    : "أراجع أنهي فئة من التغطية؟ ممكن تسأل عن الأسنان أو البصريات أو الأشعة.";
}

export class CoreCoverageConversation {
  readonly #states = new WeakMap<VerifiedSession, State>();
  readonly #backend: CoreMemberBackend;
  readonly #onError?: (code: CoreReadCode, error: unknown, startedAt: number) => void;
  readonly #composer?: Pick<CoreReplyComposer, "compose">;

  constructor(
    backend: CoreMemberBackend,
    onError?: (code: CoreReadCode, error: unknown, startedAt: number) => void,
    composer?: Pick<CoreReplyComposer, "compose">
  ) {
    this.#backend = backend;
    this.#onError = onError;
    this.#composer = composer;
  }

  clear(session: VerifiedSession): void {
    this.#states.delete(session);
  }

  async answer(
    session: VerifiedSession, localToken: string, message: string, locale: ReplyLocale, requestSignal?: AbortSignal,
    choiceSetId?: string, requestDeadline?: number
  ): Promise<AssistantReply> {
    const lifetime = this.#backend.sessionSignal?.(session);
    const interrupted = (): AssistantReply | undefined => {
      const now = Date.now();
      if (lifetime?.aborted || session.expiresAt <= now) {
        this.clear(session);
        return { status: 401, code: "VERIFICATION_REQUIRED", answer: replyCopy.verify[locale] };
      }
      if (requestSignal?.aborted || requestDeadline !== undefined && now >= requestDeadline) {
        this.clear(session);
        return { status: 503, code: "CHAT_TIMEOUT", answer: replyCopy.retry[locale] };
      }
    };
    const beforeTurn = interrupted();
    if (beforeTurn) return beforeTurn;
    const signals = [lifetime, requestSignal].filter((value): value is AbortSignal => value !== undefined);
    const now = Date.now();
    // A later request deadline cannot outlive the session signal.
    signals.push(AbortSignal.timeout(Math.max(1, session.expiresAt - now)));
    if (requestDeadline !== undefined && requestDeadline < session.expiresAt) {
      signals.push(AbortSignal.timeout(Math.max(1, Math.ceil(requestDeadline - now))));
    }
    const signal = AbortSignal.any(signals);
    const deliver = (reply: AssistantReply, focus: CoreReplyFocus, blocks: readonly CoreReplyBlock[] = [
      { id: "answer", plain: reply.answer }
    ], lead: readonly CoreReplyBlockId[] = ["answer"]) =>
      interrupted() ?? this.#composeReply(session, localToken, signal, requestDeadline, locale, reply, focus, blocks, lead);
    const clarify = (multiple = false) => {
      this.clear(session);
      const answer = this.#composer && multiple ? locale === "en"
        ? "I can check one request at a time. Which part should I start with?"
        : "أقدر أراجع طلب واحد في كل مرة. تحب أبدأ بأنهي جزء؟"
        : locale === "en"
        ? "I couldn't identify one service. Please give me one service name or code."
        : "مقدرتش أحدد خدمة واحدة. اكتب اسم خدمة واحدة أو كودها.";
      const conversational = multiple
        ? locale === "en" ? "Which part should I check first? I can handle one request at a time." :
          "تحب أبدأ بأنهي جزء؟ أقدر أراجع طلب واحد في كل مرة."
        : locale === "en" ? "Which service should I check? You can send me its name or code." :
          "تحب أراجع أنهي خدمة؟ ممكن تبعت اسمها أو كودها.";
      return deliver({ status: 200, code: "CLARIFICATION_NEEDED", answer }, multiple ? "multiple-intents" : "clarification",
        [{ id: "answer", plain: answer, conversational }]);
    };
    const choicesReply = (choices: ServiceChoices) => {
      const reply = offerChoices(choices, locale);
      const conversational = choices.hasMore ? undefined : locale === "en"
        ? "Which one should I check? Pick it from the list or send its number or name."
        : "أراجع أنهي واحدة؟ اختار من القائمة أو ابعت رقمها أو اسمها.";
      return deliver(reply, "choices", [{ id: "answer", plain: reply.answer, conversational }]);
    };
    let state = this.#states.get(session);
    if (state && state.expiresAt <= Date.now()) {
      this.clear(session);
      state = undefined;
    }
    const choices = state?.kind === "choices" ? state.choices : undefined;
    const exactNames = choices && choiceSetId === undefined ? namedChoices(choices, normalizedSelection(message)) : [];
    const purpose = nonCoveragePurpose(message);
    const memberRead: MemberQuestion | undefined = choiceSetId === undefined && !exactNames.length
      ? memberQuestion(message) ?? (purpose === "nearest-branch" ? { kind: "navigation", section: "providers" } : undefined)
      : undefined;
    // The bounded policy-number question contains a private label but supplies no identifier.
    const asksForPolicyNumber = memberRead?.kind === "fact" && memberRead.field === "policyNumber" && !/[\p{Cc}\p{Cf}]/u.test(message);
    if (!exactNames.length && !asksForPolicyNumber && hasPrivateCoverageInput(message)) {
      this.clear(session);
      return { status: 400, code: "PRIVATE_INPUT", answer: replyCopy.privateInput[locale] };
    }
    if (isThirdPartyCoverage(message) || blocksConversationLookup(message)) {
      this.clear(session);
      return { status: 200, code: "OUT_OF_SCOPE", answer: replyCopy.outOfScope[locale] };
    }
    if (this.#composer && choiceSetId === undefined && !exactNames.length &&
        (!purpose || purpose === "policy-tier" || purpose === "nearest-branch") && hasMultipleRequests(message)) {
      return clarify(true);
    }
    if (purpose && !(purpose === "policy-tier" && memberRead?.kind === "fact" && memberRead.field === "tierName") &&
        !(purpose === "nearest-branch" && memberRead?.kind === "navigation")) {
      this.clear(session);
      return { status: 200, code: "OUT_OF_SCOPE", answer: replyCopy.outOfScope[locale] };
    }
    const definition = choiceSetId === undefined && !exactNames.length
      ? definitionSubject(message, state?.kind === "topic" || state?.kind === "choices") : undefined;
    if (this.#composer && choiceSetId === undefined && !exactNames.length) {
      const followUp = asksFaqContinuation(message);
      const continuation = followUp && state?.kind === "faq" ? state.term : undefined;
      const term = continuation ?? (definition === "prior approval" || definition === "prior authorization"
        ? "PREAPPROVAL" : definition && standaloneBenefitFocus(definition));
      if (term) {
        this.#states.set(session, { kind: "faq", term, expiresAt: Math.min(session.expiresAt, Date.now() + TOPIC_TTL_MS) });
        const approvedDefinition = FAQ_DEFINITIONS[term][locale];
        const example = FAQ_EXAMPLES[term][locale];
        const blocks: CoreReplyBlock[] = [
          { id: "definition", plain: approvedDefinition, conversational: locale === "en"
            ? `Simply put, ${approvedDefinition[0].toLowerCase()}${approvedDefinition.slice(1)}` : `ببساطة، ${approvedDefinition}` },
          { id: "example", plain: example, optional: continuation ? undefined : true }
        ];
        return deliver({ status: 200, code: "FAQ", answer: continuation ? `${approvedDefinition} ${example}` : approvedDefinition },
          continuation ? "faq-example" : FAQ_FOCUS[term], blocks, ["definition"]);
      }
      if (followUp) {
        const answer = locale === "en" ? "Which insurance term would you like me to explain?" : "تحب أشرح لك أنهي مصطلح في التأمين؟";
        return deliver({ status: 200, code: "CLARIFICATION_NEEDED", answer, ...(choices ? { choices } : {}) }, "clarification");
      }
    }
    if (definition || asksDefinition(message)) {
      this.clear(session);
      return { status: 200, code: "OUT_OF_SCOPE", answer: replyCopy.outOfScope[locale] };
    }
    // An ambiguous remaining-balance question can refer to the active service or pending choices.
    const contextualBalance = memberRead?.kind === "unqualified-balance" && state !== undefined && state.kind !== "faq";
    if (memberRead && !contextualBalance) {
      const { conversational, ...result } = await this.#answerMemberQuestion(session, localToken, memberRead, locale, signal);
      const stopped = interrupted();
      if (stopped && result.status !== 401) return stopped;
      const reply = choices && choices.expiresAt > Date.now() && result.status !== 401 ? { ...result, choices } : result;
      return result.status === 200 ? deliver(reply, memberReplyFocus(result, memberRead), [{
        id: "answer", plain: reply.answer, conversational: conversational ?? memberReplyAlternative(reply.code, locale)
      }]) : reply;
    }

    const stale = (): AssistantReply => ({
      status: 200, code: "SERVICE_SELECTION_EXPIRED", answer: locale === "en"
        ? "That list is no longer active. Ask about the service again."
        : "القائمة دي انتهت. اسأل عن الخدمة تاني."
    });
    if (choiceSetId !== undefined && choices?.id !== choiceSetId) return stale();
    const subject = selectionSubject(message);
    const number = choiceNumber(subject);
    const numbered = number === undefined ? undefined : choices?.services[number - 1];
    const named = choices && !exactNames.length && number === undefined ? namedChoices(choices, subject) : exactNames;
    if (choices && (named.length > 1 || named.length === 1 && numbered && numbered !== named[0])) {
      return choicesReply(choices);
    }
    const selection = named[0] ?? numbered;
    if (!selection && number !== undefined) return choices ? choicesReply(choices) : stale();
    const inspection = inspectServiceSubject(message);
    if (!selection && (inspection.comparison || inspection.named.length > 1 || inspection.named.length && inspection.unsupported)) {
      return clarify(inspection.named.length > 1 || inspection.named.length > 0 && inspection.unsupported);
    }
    const followUpTerm = boundedBenefitFollowUp(message);
    const followUp = !inspection.named.length && (
      contextualBalance || followUpTerm !== undefined || isCoverageFollowUp(message)
    );
    if (!selection && followUp && choices) return choicesReply(choices);
    const query = selection?.serviceCode ?? (followUp ? state?.kind === "topic" ? state.serviceCode : undefined : lookupQuery(message));
    if (!query) return clarify(/\b(?:and|or)\b|(?:^|\s)(?:و|أو|او|وكمان)(?:\s|$)/iu.test(message));
    if (!followUp || selection) this.clear(session);
    const startedAt = performance.now();
    try {
      const result = await this.#backend.lookupServiceCoverage(session, query, signal, selection || followUp ? "exact-code" : undefined);
      ensureReplySession(session, await this.#backend.resolveSession(localToken), "service-lookup", signal);
      if (selection && choices && choices.expiresAt <= Date.now()) return stale();
      const expiresAt = Math.min(session.expiresAt, Date.now() + TOPIC_TTL_MS);
      if (result.kind === "ambiguous") {
        if (result.services.length < 2) return clarify();
        const pending = {
          id: randomBytes(16).toString("base64url"), expiresAt,
          services: result.services.slice(0, MAX_CHOICES), hasMore: result.services.length > MAX_CHOICES
        };
        this.#states.set(session, { kind: "choices", choices: pending, expiresAt });
        return choicesReply(pending);
      }
      if (result.kind === "unknown") {
        this.clear(session);
        const answer = locale === "en"
          ? "I couldn't find that service in the catalog. Try a different name or its service code."
          : "ملقيتش الخدمة دي في الكتالوج. جرّب اسم تاني أو اكتب كود الخدمة.";
        return deliver({ status: 200, code: "SERVICE_NOT_FOUND", answer }, "unsupported", [{
          id: "answer", plain: answer, conversational: locale === "en"
            ? "That service didn't show up in the catalog. Do you have another name for it or its service code?"
            : "الخدمة دي مش ظاهرة في كتالوج الخدمات. عندك اسم تاني ليها أو كودها؟"
        }]);
      }
      if (!followUp || selection) this.#states.set(session, { kind: "topic", serviceCode: result.coverage.serviceCode, expiresAt });
      const blocks = serviceCoverageReplyBlocks(result.coverage, locale);
      const term = followUpTerm ?? (contextualBalance ? "LIMIT" : followUp ? "COPAY" : explicitBenefitFocus(message) ?? "OVERVIEW");
      const focus = BENEFIT_BLOCK[term];
      const lead: CoreReplyBlockId[] = focus !== "status" && blocks.some(({ id }) => id === focus) ? ["status", focus] : ["status"];
      return deliver({ status: 200, code: "COVERAGE_RESULT", answer: joinServiceCoverageBlocks(blocks, locale) },
        lead.length === 1 ? "coverage" : focus === "status" ? "coverage" : focus, blocks, lead);
    } catch (error) {
      this.clear(session);
      const stopped = interrupted();
      if (error instanceof CoreReadError && error.code === "UNSUPPORTED_SERVICE") return stopped ?? clarify();
      const failure = this.#readFailure(error, startedAt, locale, "COVERAGE_UNAVAILABLE");
      return failure.status === 401 ? failure : stopped ?? failure;
    }
  }

  async #composeReply(session: VerifiedSession, localToken: string, signal: AbortSignal | undefined,
    requestDeadline: number | undefined, locale: ReplyLocale,
    reply: AssistantReply, focus: CoreReplyFocus, blocks: readonly CoreReplyBlock[], lead: readonly CoreReplyBlockId[]): Promise<AssistantReply> {
    const composer = this.#composer;
    if (!composer) return reply;

    const blocked = async (lifetime?: AbortSignal): Promise<AssistantReply | undefined> => {
      let active: VerifiedSession | null;
      try { active = await this.#backend.resolveSession(localToken); }
      catch {
        this.clear(session);
        return { status: 503, code: "IDENTITY_UNAVAILABLE", answer: replyCopy.retry[locale] };
      }
      if (active !== session || session.expiresAt <= Date.now() || lifetime?.aborted) {
        this.clear(session);
        return { status: 401, code: "VERIFICATION_REQUIRED", answer: replyCopy.verify[locale] };
      }
      if (signal?.aborted || requestDeadline !== undefined && Date.now() >= requestDeadline) {
        this.clear(session);
        return { status: 503, code: "CHAT_TIMEOUT", answer: replyCopy.retry[locale] };
      }
    };
    const before = await blocked();
    if (before) return before;
    if (blocks.length === 1 && blocks[0].conversational === undefined) return reply;
    const lifetime = this.#backend.sessionSignal?.(session);
    const compositionSignal = lifetime && signal ? AbortSignal.any([lifetime, signal]) : lifetime ?? signal;
    const remainingMs = Math.min(session.expiresAt, requestDeadline ?? session.expiresAt) - Date.now();
    const answer = await composer.compose({ locale, focus, blocks, lead }, remainingMs, compositionSignal);
    const after = await blocked(lifetime);
    if (after) return after;
    const activeChoices = reply.choices && reply.choices.expiresAt > Date.now() ? reply.choices : undefined;
    if (reply.code === "SERVICE_CHOICES" && !activeChoices) {
      this.clear(session);
      return { status: 200, code: "SERVICE_SELECTION_EXPIRED", answer: locale === "en"
        ? "That list is no longer active. Ask about the service again."
        : "القائمة دي انتهت. اسأل عن الخدمة تاني." };
    }
    const { choices: _choices, ...rest } = reply;
    return { ...rest, answer: answer ?? reply.answer, ...(activeChoices ? { choices: activeChoices } : {}) };
  }

  async #answerMemberQuestion(
    session: VerifiedSession, localToken: string, question: MemberQuestion, locale: ReplyLocale, signal?: AbortSignal
  ): Promise<AssistantReply & { conversational?: string }> {
    if (question.kind === "navigation") return { status: 200, ...renderPortalNavigation(question.section, locale) };
    if (question.kind === "policy-validity") return {
      status: 200, code: "POLICY_VALIDITY_UNAVAILABLE", answer: locale === "en"
        ? "Policy validity is unavailable here. Check your policy details in the member portal."
        : "حالة سريان الوثيقة مش متاحة هنا. راجع تفاصيل الوثيقة في بوابة الأعضاء."
    };
    if (question.kind === "category" && !question.category) return { status: 200, ...renderMemberSubLimit(question, null, locale) };
    const startedAt = performance.now();
    try {
      if (question.kind === "category") {
        const limits = await this.#backend.getMemberPolicyFact(session, "subLimits", signal);
        ensureReplySession(session, await this.#backend.resolveSession(localToken), "context", signal);
        return { status: 200, ...renderMemberSubLimit(question, limits, locale) };
      }
      const field = question.kind === "fact" ? question.field : "individualRemainingAmount";
      const value = await this.#backend.getMemberPolicyFact(session, field, signal);
      ensureReplySession(session, await this.#backend.resolveSession(localToken), "context", signal);
      return { status: 200, ...renderPolicyFact(field, value, locale) };
    } catch (error) {
      return this.#readFailure(error, startedAt, locale, "MEMBER_CONTEXT_UNAVAILABLE");
    }
  }

  #readFailure(
    error: unknown, startedAt: number, locale: ReplyLocale, unavailable: "COVERAGE_UNAVAILABLE" | "MEMBER_CONTEXT_UNAVAILABLE"
  ): AssistantReply {
    const code = error instanceof CoreReadError ? error.code : "CORE_UNAVAILABLE";
    try { this.#onError?.(code, error, startedAt); } catch { /* Diagnostics must not affect the response. */ }
    if (code === "VERIFICATION_REQUIRED") return { status: 401, code, answer: replyCopy.verify[locale] };
    if (code === "CORE_TIMEOUT" || code === "CORE_CANCELLED") {
      return { status: 503, code: "CHAT_TIMEOUT", answer: replyCopy.retry[locale] };
    }
    return { status: 503, code: unavailable, answer: replyCopy.retry[locale] };
  }
}

function ensureReplySession(
  expected: VerifiedSession, active: VerifiedSession | null, step: CoreDiagnosticStep, signal?: AbortSignal
): void {
  if (active !== expected) {
    throw new CoreReadError("VERIFICATION_REQUIRED", { step: "session-validation", upstreamStatus: null, reason: "session-expired-or-revoked" });
  }
  if (signal?.aborted) {
    throw new CoreReadError("CORE_CANCELLED", { step, upstreamStatus: null, reason: "cancelled" });
  }
}
