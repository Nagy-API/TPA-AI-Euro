import {
  CONVERSATION_FIELDS, CONVERSATION_INTENTS, CONVERSATION_PROMPT, enumField, FOCUSES, FOLLOW_UP_GROUNDING,
  FOLLOW_UP_MATCHES, SERVICE_GROUNDING, SERVICE_MATCHES, SUBJECTS,
  type BenefitTerm, type ConversationIntent, type ConversationNote, type DialogueContext, type GroundingKind, type TurnEvidence
} from "./conversation-intent.ts";
import { InferenceDeadlineError, type ConversationProvider, type InferenceMessage, type InferenceRequest, type ObjectSchema } from "./ports/conversation-inference.ts";
import { isRecord } from "./record-validation.ts";
import { FAQ_DEFINITIONS } from "./conversation-replies.ts";
import { normalizeArabic } from "./coverage-input.ts";
import { replyCopy, type ReplyLocale } from "./reply-locale.ts";

const TOOL = "get_member_coverage";
const TOOLS = [TOOL, "NONE"] as const;
const INFERENCE_BUDGET_MS = 20_000;
const MAX_OUTPUT_TOKENS = 128;
const partsIntro = "Order the approved block IDs in the reply brief. Return a JSON object with parts: an ordered array of exact block IDs. Include every required ID exactly once. Lead with the fact relevant to the supplied focus. Include optional blocks only if useful. ack can only come first and disclaimer must come last when present. Do not write any text or add facts.";
export const FAQ_EXAMPLES = {
  COPAY: { "ar-EG": "مثال بسيط: لو فحص مؤهل للتغطية وعليه نسبة تحمّل، ممكن تدفع جزء من تكلفته المؤهلة حسب الوثيقة.",
    en: "For example, if a covered test has a co-pay, you may pay a share of its eligible cost under the policy." },
  LIMIT: { "ar-EG": "مثال بسيط: لو استخدمت جزء من حد التغطية، اللي لسه متاح هو الحد المتبقي. ده لوحده ما يحددش قيمة الفاتورة.",
    en: "For example, the unused part of your allowance is your remaining limit. That alone does not determine the bill." },
  PREAPPROVAL: { "ar-EG": "مثال بسيط: لو الوثيقة اشترطت موافقة مسبقة، الجهة المختصة بتراجع الطلب الأول.",
    en: "For example, when the policy requires prior approval, the responsible team reviews the request first." }
};
const BLOCK_LABELS: Record<string, string> = {
  ack: "brief acknowledgment",
  answer: "the primary answer, or the coverage status in a benefits overview",
  copay: "the cost-sharing percentage",
  limit: "the remaining coverage limit",
  preapproval: "the requirement for prior approval or its availability",
  disclaimer: "demo-data notice",
  definition: "approved explanation of the benefit in the current answer",
  example: "approved example of the current insurance term"
};

const INTERPRETATION_SCHEMA = schema({ ...CONVERSATION_FIELDS, tool: enumField(TOOLS) });

export type InterpretedTurn = ConversationIntent & Readonly<{
  tool: (typeof TOOLS)[number];
}>;

type CompositionOutcome = "composed" | "fallback-invalid-plan" | "fallback-provider-error" | "interrupted";
type Composition = { answer: string; outcome: Exclude<CompositionOutcome, "interrupted"> };

export function isFaqSubject(subject: string): subject is keyof typeof FAQ_DEFINITIONS {
  return Object.hasOwn(FAQ_DEFINITIONS, subject);
}

export function continuedFaq(question: string, note: ConversationNote | undefined): BenefitTerm | undefined {
  return note?.kind === "faq" && asksFaqContinuation(question) ? note.subject : undefined;
}

export function asksFaqContinuation(question: string): boolean {
  const text = normalizeArabic(question).trim().replace(/[؟?!.]+$/u, "").trimEnd();
  return /^(?:(?:طيب|طب|ممكن) )?(?:اشرحه[ا]? تاني|وضح[ه]?ا? تاني|عايز مثال|مثال بسيط|explain (?:it|that) again|give me an example)$/iu.test(text);
}

function schema(properties: ObjectSchema["properties"]): ObjectSchema {
  return { type: "object", properties, required: Object.keys(properties), additionalProperties: false };
}

function matches<T extends string>(values: readonly T[], candidate: unknown): candidate is T {
  return typeof candidate === "string" && values.includes(candidate as T);
}

function exactFields(value: unknown, output: ObjectSchema): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).length === output.required.length &&
    output.required.every((key) => Object.hasOwn(value, key));
}

function noteText(note: ConversationNote): string {
  if (note.kind === "coverage") return `Discussed ${note.service}, focus ${note.focus}.`;
  if (note.kind === "faq") return `Explained the public term ${note.subject}.`;
  return `Previous response type: ${note.code}.`;
}

export class ConversationExperiment {
  private readonly provider: ConversationProvider;
  private readonly maxOutputTokens: number;
  readonly unavailableAnswer?: string;
  readonly onComposition?: (outcome: CompositionOutcome) => void;

  constructor(provider: ConversationProvider, options: Readonly<{
    maxOutputTokens?: number; unavailableAnswer?: string; onComposition?: (outcome: CompositionOutcome) => void
  }> = {}) {
    this.provider = provider;
    this.maxOutputTokens = options.maxOutputTokens ?? MAX_OUTPUT_TOKENS;
    this.unavailableAnswer = options.unavailableAnswer;
    this.onComposition = options.onComposition;
  }

  begin(question: string, sessionRemainingMs: number, signal: AbortSignal): ConversationTurn {
    return new ConversationTurn(this.provider, question, Math.min(INFERENCE_BUDGET_MS, sessionRemainingMs), signal,
      this.maxOutputTokens);
  }
}

class ConversationTurn {
  private readonly provider: ConversationProvider;
  private readonly question: string;
  private readonly deadline: number;
  private readonly budgetSignal: AbortSignal;
  private readonly signal: AbortSignal;
  private readonly maxOutputTokens: number;

  constructor(provider: ConversationProvider, question: string, budgetMs: number, signal: AbortSignal,
    maxOutputTokens: number) {
    this.provider = provider;
    this.question = question;
    this.deadline = Date.now() + budgetMs;
    this.budgetSignal = AbortSignal.timeout(budgetMs);
    this.signal = AbortSignal.any([signal, this.budgetSignal]);
    this.maxOutputTokens = maxOutputTokens;
  }

  async interpret(context: DialogueContext, recent: readonly ConversationNote[]): Promise<InterpretedTurn> {
    const trustedContext = JSON.stringify(context);
    const prompt = CONVERSATION_PROMPT + `
The prior user/assistant pairs are sanitized summaries, for continuity only. The current authoritative topic is ${trustedContext}.
Return four keys: intent, subject, focus, and tool. Set tool to get_member_coverage for COVERAGE_LOOKUP with one catalog service as subject or FOLLOW_UP with subject NONE and an active topic. Otherwise set tool to NONE.
«هل الرنين المغناطيسي مغطى؟» => {"intent":"COVERAGE_LOOKUP","subject":"MRI","focus":"OVERVIEW","tool":"get_member_coverage"}
«وطب نسبة التحمل كام؟» with an active topic => {"intent":"FOLLOW_UP","subject":"NONE","focus":"COPAY","tool":"get_member_coverage"}
«وطب نسبة التحمل كام؟» without an active topic => {"intent":"FOLLOW_UP","subject":"NONE","focus":"COPAY","tool":"NONE"}
«يعني إيه نسبة التحمل؟» => {"intent":"FAQ","subject":"COPAY","focus":"OVERVIEW","tool":"NONE"}`;
    const history = recent.flatMap((note): InferenceMessage[] => [
      { role: "user", content: "Prior turn (sanitized context record)." },
      { role: "assistant", content: noteText(note) }
    ]);
    const value = await this.infer("interpret", prompt, INTERPRETATION_SCHEMA, history);
    if (!exactFields(value, INTERPRETATION_SCHEMA) ||
        !matches(CONVERSATION_INTENTS, value.intent) || !matches(SUBJECTS, value.subject) || !matches(FOCUSES, value.focus) ||
        !matches(TOOLS, value.tool)) {
      throw new Error("INVALID_TURN_PROPOSAL");
    }
    return { intent: value.intent, subject: value.subject, focus: value.focus, tool: value.tool };
  }

  async ground(kind: GroundingKind): Promise<TurnEvidence> {
    const service = kind === "service";
    const valid = service ? SERVICE_MATCHES : FOLLOW_UP_MATCHES;
    const format = schema({ match: enumField(valid), quote: { type: "string", maxLength: 500 } });
    const value = await this.infer("ground", service ? SERVICE_GROUNDING : FOLLOW_UP_GROUNDING, format);
    if (!exactFields(value, format) || !matches<string>(valid, value.match) ||
        typeof value.quote !== "string" || value.quote.length > 500) {
      throw new Error("INVALID_TURN_EVIDENCE");
    }
    return { match: value.match, quote: value.quote };
  }

  async compose(required: Readonly<Record<string, string>>, note: ConversationNote, explainBenefit: boolean,
    locale: ReplyLocale): Promise<Composition> {
    const blocks: Record<string, string> = { ack: replyCopy.ack[locale], ...required };
    if (note.kind === "faq" && !Object.hasOwn(required, "example")) blocks.example = FAQ_EXAMPLES[note.subject][locale];
    if (note.kind === "coverage" && explainBenefit && note.focus !== "OVERVIEW") {
      blocks.definition = FAQ_DEFINITIONS[note.focus][locale];
    }
    const keys = Object.keys(blocks);
    const labels = Object.fromEntries(keys.map((id) => [id, BLOCK_LABELS[id]]));
    const mandatory = Object.keys(required);
    const format = schema({ parts: { type: "array", items: enumField(keys), minItems: mandatory.length, maxItems: keys.length } });
    try {
      const replyFocus = note.kind === "coverage" ? note.focus : note.kind === "faq" ? note.subject : note.code;
      const brief = JSON.stringify({ kind: note.kind, focus: replyFocus, required: mandatory, labels });
      const value = await this.infer("compose", partsIntro, format, [], brief);
      if (exactFields(value, format) && Array.isArray(value.parts)) {
        const parts: unknown[] = value.parts;
        if (parts.length <= keys.length && new Set(parts).size === parts.length && mandatory.every((id) => parts.includes(id)) &&
            parts.every((part): part is string => matches(keys, part)) &&
            (!mandatory.includes("disclaimer") || parts.at(-1) === "disclaimer") &&
            (!parts.includes("ack") || parts[0] === "ack")) {
          return { answer: parts.map((part) => blocks[part]).join(" "), outcome: "composed" };
        }
      }
    } catch (error) {
      if (error instanceof InferenceDeadlineError) throw error;
      return { answer: Object.values(required).join(" "), outcome: "fallback-provider-error" };
    }
    return { answer: Object.values(required).join(" "), outcome: "fallback-invalid-plan" };
  }

  private async infer(stage: NonNullable<InferenceRequest["stage"]>, system: string, output: ObjectSchema,
    history: readonly InferenceMessage[] = [], input = this.question): Promise<unknown> {
    const timeoutMs = this.deadline - Date.now();
    if (this.budgetSignal.aborted || timeoutMs < 100) throw new InferenceDeadlineError();
    this.signal.throwIfAborted();
    // Race even adapters that do not settle on cancellation. Late output is never committed.
    let onAbort = () => {};
    const stopped = new Promise<never>((_, reject) => {
      onAbort = () => reject(this.budgetSignal.aborted ? new InferenceDeadlineError() : this.signal.reason);
      this.signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      const value = await Promise.race([stopped, this.provider.infer({
        stage, messages: [{ role: "system", content: system }, ...history, { role: "user", content: input }],
        schema: output, timeoutMs, maxOutputTokens: this.maxOutputTokens
      }, this.signal)]);
      if (this.budgetSignal.aborted || Date.now() >= this.deadline) throw new InferenceDeadlineError();
      this.signal.throwIfAborted();
      return value;
    } finally {
      this.signal.removeEventListener("abort", onAbort);
    }
  }
}
