import type { AssistantReply } from "./coverage-assistant.ts";
import { CoreReadError, type CoreMemberBackend } from "./ports/core-member.ts";
import type { VerifiedSession } from "./contracts.ts";
import { isCoverageFollowUp } from "./coverage-conversation.ts";
import {
  asksDefinition, blocksConversationLookup, boundedBenefitFollowUp, hasPrivateCoverageInput, inspectServiceSubject,
  isThirdPartyCoverage, nonCoveragePurpose
} from "./coverage-input.ts";
import { renderServiceCoverage } from "./core-member-replies.ts";
import { replyCopy, type ReplyLocale } from "./reply-locale.ts";

const TOPIC_TTL_MS = 120_000;
const WRAPPERS = [
  /^(?:is|are) (.+?) (?:covered|included)(?: (?:by (?:my )?insurance|in my policy))?$/iu,
  /^(?:(?:does|will) (?:my )?insurance cover|(?:check|show me) (?:coverage|copay|preapproval) for|(?:what(?:'s| is) )?(?:the )?copay for) (.+)$/iu,
  /^(?:هل )?(.+?) (?:متغط[يىة]|مغط[يىةاه]|مشمول[ة]?|داخل الت[أا]مين)(?: (?:في|مع) الت[أا]مين)?$/u,
  /^(?:هل )?(?:الت[أا]مين|وثيقتي) (?:بيغطي|بتغطي|يغطي|تغطي) (.+)$/u,
  /^(?:نسبة التحمل|الحد المتبقي|الموافقة المسبقة) (?:لـ?|على)\s*(.+)$/u
];

function lookupQuery(message: string): string | undefined {
  const text = message.replace(/[؟?!.]+$/gu, "").trim().replace(/\s+/gu, " ");
  const candidate = WRAPPERS.map((pattern) => pattern.exec(text)?.[1]).find((value) => value !== undefined);
  const subject = candidate?.trim() ?? text;
  if (subject.length > 120 || subject.split(" ").length > 8 ||
      /\b(?:and|or|versus|vs|not)\b|(?:^|\s)(?:أو|او|و|مقابل|مش)(?:\s|$)/iu.test(subject) ||
      /[?/،,;:]/u.test(subject) || !/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} ()-]*$/u.test(subject)) return undefined;
  if (!candidate && /\b(?:covered|coverage|insurance|pay|approve)\b|الت[أا]مين|موافق[ةه]|مغط/u.test(subject)) return undefined;
  return subject;
}

export class CoreCoverageConversation {
  readonly #topics = new WeakMap<VerifiedSession, { serviceCode: string; expiresAt: number }>();
  readonly #backend: CoreMemberBackend;

  constructor(backend: CoreMemberBackend) {
    this.#backend = backend;
  }

  async answer(
    session: VerifiedSession, localToken: string, message: string, locale: ReplyLocale, signal?: AbortSignal
  ): Promise<AssistantReply> {
    const clarify = (): AssistantReply => {
      this.#topics.delete(session);
      return { status: 200, code: "CLARIFICATION_NEEDED", answer: locale === "en"
        ? "I couldn't identify one service. Please give me one service name or code."
        : "مقدرتش أحدد خدمة واحدة. اكتب اسم خدمة واحدة أو كودها." };
    };
    if (hasPrivateCoverageInput(message)) {
      this.#topics.delete(session);
      return { status: 400, code: "PRIVATE_INPUT", answer: replyCopy.privateInput[locale] };
    }
    const purpose = nonCoveragePurpose(message);
    if (isThirdPartyCoverage(message) || blocksConversationLookup(message) || purpose || asksDefinition(message)) {
      this.#topics.delete(session);
      return { status: 200, code: "OUT_OF_SCOPE", answer: replyCopy.outOfScope[locale] };
    }
    const inspection = inspectServiceSubject(message);
    if (inspection.comparison || inspection.named.length > 1 || inspection.named.length && inspection.unsupported) return clarify();
    const followUp = !inspection.named.length && (boundedBenefitFollowUp(message) !== undefined || isCoverageFollowUp(message));
    const topic = this.#topics.get(session);
    const query = followUp
      ? topic && topic.expiresAt > Date.now() ? topic.serviceCode : undefined
      : lookupQuery(message);
    if (!query) return clarify();
    try {
      const result = await this.#backend.lookupServiceCoverage(session, query, signal);
      if (await this.#backend.resolveSession(localToken) !== session) throw new CoreReadError("VERIFICATION_REQUIRED");
      if (signal?.aborted) throw new CoreReadError("CORE_CANCELLED");
      if (!result || followUp && result.serviceCode !== query) return clarify();
      if (!followUp) this.#topics.set(session, {
        serviceCode: result.serviceCode, expiresAt: Math.min(session.expiresAt, Date.now() + TOPIC_TTL_MS)
      });
      return { status: 200, code: "COVERAGE_RESULT", answer: renderServiceCoverage(result, locale) };
    } catch (error) {
      this.#topics.delete(session);
      if (error instanceof CoreReadError) {
        if (error.code === "VERIFICATION_REQUIRED") return { status: 401, code: error.code, answer: replyCopy.verify[locale] };
        if (error.code === "UNSUPPORTED_SERVICE") return clarify();
        if (error.code === "CORE_TIMEOUT" || error.code === "CORE_CANCELLED") {
          return { status: 503, code: "CHAT_TIMEOUT", answer: replyCopy.retry[locale] };
        }
      }
      return { status: 503, code: "COVERAGE_UNAVAILABLE", answer: replyCopy.retry[locale] };
    }
  }
}
