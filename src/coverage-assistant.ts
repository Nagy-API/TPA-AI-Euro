import { CHAT_REQUEST_TIMEOUT_MS, isServiceCode } from "./contracts.ts";
import { validateCoverageResponse } from "./coverage-validation.ts";
import type { Coverage, CoverageIntentSelector, ToolSelection, TpaBackend, VerifiedSession } from "./contracts.ts";
import type { DemoMemberAuth } from "./demo-auth/member-auth.ts";
import { asksCustomerServiceContact, asksReferralFollowUp, explicitBenefitFocus, hasPrivateCoverageInput, inspectServiceSubject, isGroundedCoverageService, isShortCbcSelection, isPublicContactQuestion, isThirdPartyCoverage, nonCoveragePurpose } from "./coverage-input.ts";
import { isCoverageFollowUp } from "./coverage-conversation.ts";
import { type ConversationInterpreter, type ConversationNote } from "./conversation-intent.ts";
import { conversationReply, coverageBlocks, explainConversation, formatFocusedCoverage, serviceName } from "./conversation-replies.ts";
import { resolveBoundedBenefit, resolveTurn } from "./turn-resolution.ts";
import { continuedFaq, FAQ_EXAMPLES, isFaqSubject, type ConversationExperiment } from "./conversation-experiment.ts";
import { InferenceDeadlineError } from "./ports/conversation-inference.ts";
import { replyCopy, replyLocale, type ReplyLocale } from "./reply-locale.ts";
import type { CoreCoverageConversation, ServiceChoices } from "./core-coverage-conversation.ts";

export type AssistantReply = Readonly<{ status: number; code: string; answer: string; choices?: ServiceChoices }>;
type ConversationDelivery = {
  update?: () => void;
  compose?: boolean;
  note?: ConversationNote;
  explainBenefit?: boolean;
  blocks?: Readonly<Record<string, string>>;
};
function unavailable(code: string, locale: ReplyLocale): AssistantReply {
  return { status: 503, code, answer: replyCopy.retry[locale] };
}
function verificationRequired(locale: ReplyLocale): AssistantReply {
  return { status: 401, code: "VERIFICATION_REQUIRED", answer: replyCopy.verify[locale] };
}
export function chatTimeout(locale: ReplyLocale): AssistantReply {
  return unavailable("CHAT_TIMEOUT", locale);
}

export class CoverageAssistant {
  private readonly backend: TpaBackend;
  private readonly selector: CoverageIntentSelector;
  private readonly memberAuth?: DemoMemberAuth;
  private readonly interpreter?: ConversationInterpreter;
  private readonly experiment?: ConversationExperiment;
  private readonly coreConversation?: CoreCoverageConversation;
  private readonly inFlight = new WeakSet<VerifiedSession>();
  private readonly replyLocales = new WeakMap<VerifiedSession, ReplyLocale>();
  constructor(
    backend: TpaBackend, selector: CoverageIntentSelector, memberAuth?: DemoMemberAuth,
    interpreter?: ConversationInterpreter, experiment?: ConversationExperiment, coreConversation?: CoreCoverageConversation
  ) {
    this.backend = backend;
    this.selector = selector;
    this.memberAuth = memberAuth;
    this.interpreter = interpreter;
    this.experiment = experiment;
    this.coreConversation = coreConversation;
  }

  async answer(
    sessionToken: string | undefined, question: unknown, requestSignal?: AbortSignal, requestDeadline?: number,
    requestedLocale?: ReplyLocale, choiceSetId?: string
  ): Promise<AssistantReply> {
    let locale = replyLocale(question, requestedLocale);
    if (!sessionToken) return { status: 401, code: "VERIFICATION_REQUIRED", answer: replyCopy.verifyFirst[locale] };
    let session;
    try {
      session = await this.backend.resolveSession(sessionToken);
    } catch {
      return unavailable("IDENTITY_UNAVAILABLE", locale);
    }
    if (!session || (this.memberAuth ? !this.memberAuth.isActive(session) : session.expiresAt <= Date.now())) {
      return verificationRequired(locale);
    }
    locale = replyLocale(question, requestedLocale, this.replyLocales.get(session));
    if (typeof question !== "string" || !question.trim() || question.length > 500) {
      return { status: 400, code: "INVALID_QUESTION", answer: replyCopy.invalidQuestion[locale] };
    }
    const message = question.trim();
    if (this.coreConversation) {
      if (this.inFlight.has(session)) return { status: 409, code: "CHAT_BUSY", answer: replyCopy.busy[locale] };
      this.replyLocales.set(session, locale);
      this.inFlight.add(session);
      try {
        return await this.coreConversation.answer(session, sessionToken, message, locale, requestSignal, choiceSetId, requestDeadline);
      } finally {
        this.inFlight.delete(session);
      }
    }
    if (requestSignal?.aborted) return chatTimeout(locale);
    const remainingMs = this.memberAuth?.remainingSessionMs(session) ?? session.expiresAt - Date.now();
    if (remainingMs <= 0) return verificationRequired(locale);
    const expiry = remainingMs <= CHAT_REQUEST_TIMEOUT_MS ? AbortSignal.timeout(remainingMs) : undefined;
    const signal = requestSignal && expiry ? AbortSignal.any([requestSignal, expiry]) : requestSignal ?? expiry;
    if ((this.interpreter || this.experiment) && this.memberAuth) {
      if (this.inFlight.has(session)) {
        return { status: 409, code: "CHAT_BUSY", answer: replyCopy.busy[locale] };
      }
      this.replyLocales.set(session, locale);
      this.inFlight.add(session);
      try {
        const lifetime = this.experiment ? this.memberAuth.conversationSignal(session) : undefined;
        const conversationSignal = signal && lifetime ? AbortSignal.any([signal, lifetime]) : signal ?? lifetime;
        return await this.answerConversation(session, message, this.memberAuth, locale, conversationSignal, requestDeadline);
      } finally {
        this.inFlight.delete(session);
      }
    }
    this.replyLocales.set(session, locale);
    const otherPerson = isThirdPartyCoverage(message);
    const followUp = this.memberAuth && !otherPerson && isCoverageFollowUp(message) ? message : "";
    let selection: ToolSelection;
    try {
      selection = otherPerson || followUp ? { kind: "clarify" } : await this.selector.selectCoverageIntent(message, signal);
    } catch {
      if (expiry?.aborted) return verificationRequired(locale);
      if (requestSignal?.aborted) return chatTimeout(locale);
      return unavailable("AI_UNAVAILABLE", locale);
    }
    if (expiry?.aborted) return verificationRequired(locale);
    if (requestSignal?.aborted) return chatTimeout(locale);
    const explicitService = selection.kind === "tool" && selection.name === "get_member_coverage" &&
      isServiceCode(selection.serviceCode) && isGroundedCoverageService(message, selection.serviceCode)
      ? selection.serviceCode
      : undefined;
    const serviceCode = this.memberAuth
      ? this.memberAuth.resolveConversationService(session, followUp, explicitService)
      : explicitService;
    if (serviceCode === null) return unavailable("COVERAGE_UNAVAILABLE", locale);
    if (!serviceCode) {
      const answer = otherPerson
        ? replyCopy.legacyOther[locale]
        : replyCopy.legacyClarify[locale];
      return { status: 200, code: "CLARIFICATION_NEEDED", answer };
    }
    let coverage: Coverage;
    try {
      // Backend data is untrusted at runtime, regardless of TypeScript annotations.
      coverage = validateCoverageResponse(await this.backend.getCoverage(session, serviceCode), serviceCode);
    } catch {
      return unavailable("COVERAGE_UNAVAILABLE", locale);
    }
    if (expiry?.aborted) return verificationRequired(locale);
    if (requestSignal?.aborted) return chatTimeout(locale);
    if (this.memberAuth && !this.memberAuth.isActive(session)) return unavailable("COVERAGE_UNAVAILABLE", locale);
    return { status: 200, code: "COVERAGE_RESULT", answer: Object.values(coverageBlocks(coverage, locale)).join(" ") };
  }

  private async answerConversation(
    session: VerifiedSession, message: string, auth: DemoMemberAuth, locale: ReplyLocale, signal?: AbortSignal, requestDeadline?: number
  ): Promise<AssistantReply> {
    const clear = () => auth.resolveConversationService(session, "", undefined);
    const interrupted = () => !auth.isActive(session) ? verificationRequired(locale) :
      signal?.aborted || this.experiment && requestDeadline !== undefined && Date.now() >= requestDeadline
        ? chatTimeout(locale) : undefined;
    const remainingSessionMs = auth.remainingSessionMs(session);
    const remainingRequestMs = requestDeadline === undefined ? Infinity : requestDeadline - Date.now();
    if (this.experiment) {
      const stoppedBeforeTurn = interrupted();
      if (stoppedBeforeTurn) return stoppedBeforeTurn;
      if (remainingSessionMs <= 0) return verificationRequired(locale);
      if (remainingRequestMs < 100) return chatTimeout(locale);
    }
    const turn = this.experiment && signal
      ? this.experiment.begin(message, Math.min(remainingSessionMs, remainingRequestMs), signal) : undefined;
    const recent = turn ? auth.recentConversationTurns(session) : [];
    const deliver = async (
      reply: { code: string; answer: string },
      { update, compose = true, note = { kind: "reply", code: reply.code }, explainBenefit = false,
        blocks = { answer: reply.answer } }: ConversationDelivery = {}
    ): Promise<AssistantReply> => {
      let answer = reply.answer;
      if (turn) {
        let composition: Awaited<ReturnType<typeof turn.compose>> | undefined;
        if (compose) {
          try {
            composition = await turn.compose(blocks, note, explainBenefit, locale);
          } catch (error) {
            if (!(error instanceof InferenceDeadlineError)) throw error;
            this.experiment?.onComposition?.("interrupted");
            return interrupted() ?? chatTimeout(locale);
          }
        }
        const stopped = interrupted();
        if (composition) {
          this.experiment?.onComposition?.(stopped ? "interrupted" : composition.outcome);
          answer = composition.answer;
        }
        if (stopped) return stopped;
        auth.rememberConversationTurn(session, note);
      }
      update?.();
      return { status: 200, code: reply.code, answer };
    };
    const decline = (code: string, answer: string, compose = false) => deliver({ code, answer }, { update: clear, compose });
    const context = auth.conversationContext(session);
    if (hasPrivateCoverageInput(message) && !isPublicContactQuestion(message, context.kind === "referral")) {
      return decline("CLARIFICATION_NEEDED", replyCopy.privateInput[locale]);
    }
    const purpose = nonCoveragePurpose(message);
    if (purpose !== "approval-action" && asksCustomerServiceContact(message, context.kind === "referral")) {
      return deliver({ code: "OUT_OF_SCOPE", answer: replyCopy.contact[locale] }, {
        compose: false,
        update: context.kind === "referral" ? undefined : () => auth.offerConversationReferral(session, "contact")
      });
    }
    if (purpose) {
      const reply = explainConversation(purpose, locale);
      return decline(reply.code, reply.answer);
    }
    const clues = inspectServiceSubject(message);
    if (clues.unsupported && clues.named.length === 0 && !clues.comparison) {
      // This is a public catalog answer, even when a service possessive resembles an account cue.
      return deliver(explainConversation("unsupported", locale), { update: () => auth.offerConversationReferral(session, "unsupported"), compose: false });
    }
    if (isThirdPartyCoverage(message)) return decline("OUT_OF_SCOPE", replyCopy.otherAccount[locale]);
    if (context.kind === "referral" && clues.named.length === 0 && asksReferralFollowUp(message)) {
      return deliver(explainConversation("referral", locale), { compose: false });
    }
    if (clues.named.length > 1) {
      const reply = conversationReply({ intent: "CLARIFY", subject: "MULTIPLE", focus: "OVERVIEW" }, locale);
      return deliver(reply, { update: () => auth.awaitConversationService(session, explicitBenefitFocus(message) ?? "OVERVIEW") });
    }

    const faqSubject = turn ? continuedFaq(message, recent.at(-1)) : undefined;
    if (faqSubject) {
      const reply = conversationReply({ intent: "FAQ", subject: faqSubject, focus: "OVERVIEW" }, locale);
      return deliver(reply, { note: { kind: "faq", subject: faqSubject },
        blocks: { answer: reply.answer, example: FAQ_EXAMPLES[faqSubject][locale] } });
    }

    const localBenefit = turn && resolveBoundedBenefit(message, auth.conversationContext(session));
    let resolution: ReturnType<typeof resolveTurn>;
    try {
      if (localBenefit) {
        resolution = localBenefit;
      } else {
        const experimentalProposal = turn && await turn.interpret(context, recent);
        const proposal = experimentalProposal ?? await this.interpreter!.interpret(message, context, signal);
        const current = auth.conversationContext(session);
        resolution = resolveTurn(message, current, proposal);
        if (resolution.action === "ground" && !interrupted() && (!experimentalProposal || experimentalProposal.tool !== "NONE")) {
          const kind = resolution.kind;
          const evidence = turn ? await turn.ground(kind) : await this.interpreter!.ground(message, kind, signal);
          resolution = resolveTurn(message, auth.conversationContext(session), proposal, { kind, evidence });
        }
        if (experimentalProposal && resolution.action === "lookup") {
          const { tool, intent, subject } = experimentalProposal;
          const active = auth.conversationContext(session);
          const explicitSelection = resolution.topic === "replace" ||
            resolution.service === "CBC" && isShortCbcSelection(message);
          const matchesRequest = explicitSelection
            ? intent === "COVERAGE_LOOKUP" && subject === resolution.service
            : intent === "FOLLOW_UP" && subject === "NONE" &&
              active.kind === "active" && active.service === resolution.service;
          if (tool !== "get_member_coverage" || !matchesRequest) {
            resolution = { action: "clarify", focus: resolution.focus, reason: "conflict" };
          }
        }
      }
    } catch (error) {
      const stopped = interrupted();
      if (turn && error instanceof InferenceDeadlineError) return stopped ?? chatTimeout(locale);
      if (!turn || !stopped) clear();
      return stopped ?? { status: 503, code: "AI_UNAVAILABLE", answer: locale === "ar-EG" && this.experiment?.unavailableAnswer || replyCopy.assistantUnavailable[locale] };
    }
    const stopped = interrupted();
    if (stopped) {
      if (!turn) clear();
      return stopped;
    }
    if (resolution.action === "reply") {
      const reply = conversationReply(resolution.reply, locale);
      const subject = resolution.reply.subject;
      const note = reply.code === "FAQ" && isFaqSubject(subject) ? { kind: "faq", subject } as const : undefined;
      return deliver(reply, { update: resolution.topic === "clear" ? clear : undefined, note });
    }
    if (resolution.action === "explain") {
      const update = resolution.purpose === "unsupported" ? () => auth.offerConversationReferral(session, "unsupported") :
        resolution.topic === "clear" ? clear : undefined;
      const compose = resolution.purpose !== "unsupported" && resolution.purpose !== "referral";
      return deliver(explainConversation(resolution.purpose, locale), { update, compose });
    }
    if (resolution.action === "clarify-benefit") {
      const name = serviceName(resolution.service, locale);
      return deliver({ code: "CLARIFICATION_NEEDED",
        answer: locale === "en" ? `For ${name}, do you mean the co-pay, remaining limit, or prior approval requirement?` :
          `لو لسه بتسأل عن ${name}، تقصد نسبة التحمل، الحد المتبقي، ولا شرط الموافقة المسبقة؟` });
    }
    if (resolution.action === "ground" || resolution.action === "clarify" && resolution.reason === "conflict") {
      return decline("CLARIFICATION_NEEDED", replyCopy.clarifyService[locale], true);
    }
    if (resolution.action === "clarify") {
      const { reason, focus } = resolution;
      const reply = conversationReply({ intent: reason === "multiple" ? "CLARIFY" : "FOLLOW_UP",
        subject: reason === "multiple" ? "MULTIPLE" : "NONE", focus }, locale);
      return deliver(reply, { update: () => auth.awaitConversationService(session, focus), compose: !localBenefit });
    }
    const { service: serviceCode, focus, topic } = resolution;
    if (topic === "replace" && !turn) clear();

    let coverage: Coverage;
    try {
      coverage = validateCoverageResponse(await this.backend.getCoverage(session, serviceCode), serviceCode);
    } catch {
      const stopped = interrupted();
      if (!turn || !stopped) clear();
      return stopped ?? unavailable("COVERAGE_UNAVAILABLE", locale);
    }
    const finished = interrupted();
    if (finished) {
      if (!turn) clear();
      return finished;
    }
    if (coverage.coverageStatus === "UNKNOWN") {
      return deliver({ code: "COVERAGE_NOT_AVAILABLE", answer: formatFocusedCoverage(coverage, focus, locale) ?? replyCopy.retry[locale] },
        { update: () => auth.offerConversationReferral(session, "unavailable"), compose: false });
    }
    const focusedAnswer = formatFocusedCoverage(coverage, focus, locale);
    const blocks = focusedAnswer ? { answer: focusedAnswer } : coverageBlocks(coverage, locale);
    return deliver({ code: "COVERAGE_RESULT", answer: Object.values(blocks).join(" ") },
      { update: topic === "replace" ? () => auth.resolveConversationService(session, "", serviceCode) : undefined,
        note: { kind: "coverage", service: serviceCode, focus }, compose: !localBenefit,
        explainBenefit: coverage.coverageStatus !== "NOT_COVERED", blocks });
  }
}
