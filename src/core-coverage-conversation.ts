import { randomBytes } from "node:crypto";
import type { AssistantReply } from "./coverage-assistant.ts";
import { CoreReadError, type CatalogService, type CoreMemberBackend, type CoreReadCode } from "./ports/core-member.ts";
import type { VerifiedSession } from "./contracts.ts";
import { isCoverageFollowUp } from "./coverage-conversation.ts";
import {
  asksDefinition, blocksConversationLookup, boundedBenefitFollowUp, hasPrivateCoverageInput, inspectServiceSubject,
  isThirdPartyCoverage, nonCoveragePurpose
} from "./coverage-input.ts";
import { renderServiceCoverage } from "./core-member-replies.ts";
import { replyCopy, type ReplyLocale } from "./reply-locale.ts";

const TOPIC_TTL_MS = 120_000;
const MAX_CHOICES = 6;
export type ServiceChoices = Readonly<{ id: string; expiresAt: number; services: readonly CatalogService[]; hasMore: boolean }>;
type State = { kind: "topic"; serviceCode: string; expiresAt: number } |
  { kind: "choices"; choices: ServiceChoices; expiresAt: number };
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

export class CoreCoverageConversation {
  readonly #states = new WeakMap<VerifiedSession, State>();
  readonly #backend: CoreMemberBackend;
  readonly #onError?: (code: CoreReadCode, error: unknown, startedAt: number) => void;

  constructor(
    backend: CoreMemberBackend,
    onError?: (code: CoreReadCode, error: unknown, startedAt: number) => void
  ) {
    this.#backend = backend;
    this.#onError = onError;
  }

  clear(session: VerifiedSession): void {
    this.#states.delete(session);
  }

  async answer(
    session: VerifiedSession, localToken: string, message: string, locale: ReplyLocale, signal?: AbortSignal, choiceSetId?: string
  ): Promise<AssistantReply> {
    const clarify = (): AssistantReply => {
      this.clear(session);
      return { status: 200, code: "CLARIFICATION_NEEDED", answer: locale === "en"
        ? "I couldn't identify one service. Please give me one service name or code."
        : "مقدرتش أحدد خدمة واحدة. اكتب اسم خدمة واحدة أو كودها." };
    };
    let state = this.#states.get(session);
    if (state && state.expiresAt <= Date.now()) {
      this.clear(session);
      state = undefined;
    }
    const choices = state?.kind === "choices" ? state.choices : undefined;
    const exactNames = choices && choiceSetId === undefined ? namedChoices(choices, normalizedSelection(message)) : [];
    if (!exactNames.length && hasPrivateCoverageInput(message)) {
      this.clear(session);
      return { status: 400, code: "PRIVATE_INPUT", answer: replyCopy.privateInput[locale] };
    }
    const purpose = nonCoveragePurpose(message);
    if (isThirdPartyCoverage(message) || blocksConversationLookup(message) || purpose || asksDefinition(message)) {
      this.clear(session);
      return { status: 200, code: "OUT_OF_SCOPE", answer: replyCopy.outOfScope[locale] };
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
      return offerChoices(choices, locale);
    }
    const selection = named[0] ?? numbered;
    if (!selection && number !== undefined) return choices ? offerChoices(choices, locale) : stale();
    const inspection = inspectServiceSubject(message);
    if (!selection && (inspection.comparison || inspection.named.length > 1 || inspection.named.length && inspection.unsupported)) return clarify();
    const followUp = !inspection.named.length && (boundedBenefitFollowUp(message) !== undefined || isCoverageFollowUp(message));
    if (!selection && followUp && choices) return offerChoices(choices, locale);
    const query = selection?.serviceCode ?? (followUp ? state?.kind === "topic" ? state.serviceCode : undefined : lookupQuery(message));
    if (!query) return clarify();
    if (!followUp || selection) this.clear(session);
    const startedAt = performance.now();
    try {
      const result = await this.#backend.lookupServiceCoverage(session, query, signal, selection || followUp ? "exact-code" : undefined);
      if (await this.#backend.resolveSession(localToken) !== session) {
        throw new CoreReadError("VERIFICATION_REQUIRED", { step: "session-validation", upstreamStatus: null, reason: "session-expired-or-revoked" });
      }
      if (signal?.aborted) {
        throw new CoreReadError("CORE_CANCELLED", { step: "service-lookup", upstreamStatus: null, reason: "cancelled" });
      }
      if (selection && choices && choices.expiresAt <= Date.now()) return stale();
      const expiresAt = Math.min(session.expiresAt, Date.now() + TOPIC_TTL_MS);
      if (result.kind === "ambiguous") {
        if (result.services.length < 2) return clarify();
        const pending = {
          id: randomBytes(16).toString("base64url"), expiresAt,
          services: result.services.slice(0, MAX_CHOICES), hasMore: result.services.length > MAX_CHOICES
        };
        this.#states.set(session, { kind: "choices", choices: pending, expiresAt });
        return offerChoices(pending, locale);
      }
      if (result.kind === "unknown") {
        this.clear(session);
        return { status: 200, code: "SERVICE_NOT_FOUND", answer: locale === "en"
          ? "I couldn't find that service in the catalog. Try a different name or its service code."
          : "ملقيتش الخدمة دي في الكتالوج. جرّب اسم تاني أو اكتب كود الخدمة." };
      }
      if (!followUp || selection) this.#states.set(session, { kind: "topic", serviceCode: result.coverage.serviceCode, expiresAt });
      return { status: 200, code: "COVERAGE_RESULT", answer: renderServiceCoverage(result.coverage, locale) };
    } catch (error) {
      this.clear(session);
      const code: CoreReadCode = error instanceof CoreReadError ? error.code : "CORE_UNAVAILABLE";
      if (code !== "UNSUPPORTED_SERVICE") {
        try { this.#onError?.(code, error, startedAt); } catch { /* Diagnostics must not affect the response. */ }
      }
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
