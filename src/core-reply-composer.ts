import { InferenceDeadlineError, InvalidInferenceOutputError, type ConversationProvider, type ObjectSchema } from "./ports/conversation-inference.ts";
import { isRecord } from "./record-validation.ts";
import type { ReplyLocale } from "./reply-locale.ts";

export const CORE_COMPOSITION_TIMEOUT_MS = 5_000;
export const CORE_COMPOSITION_MAX_OUTPUT_TOKENS = 256;

export type CoreReplyFocus = "coverage" | "copay" | "balance" | "approval" | "policy" | "category" |
  "clarification" | "multiple-intents" | "choices" | "unavailable" | "unsupported" | "navigation" |
  "faq-copay" | "faq-limit" | "faq-preapproval" | "faq-example";
export type CoreReplyBlockId = "answer" | "status" | "copay" | "balance" | "approval" | "sublimit" | "price" | "definition" | "example";
export type CoreReplyBlock = Readonly<{
  id: CoreReplyBlockId;
  plain: string;
  conversational?: string;
  optional?: true;
}>;
type Wording = "plain" | "conversational";
type Part = Readonly<{ id: CoreReplyBlockId; wording: Wording }>;
type Rejection = "missing-required" | "unsupported-block-or-wording" | "invalid-shape" | "duplicate-block" | "invalid-order" |
  "adapter-rejected-output";
type CompositionOutcome = "composed" | "fallback-invalid-plan" | "fallback-provider-error" | "fallback-timeout" | "interrupted";
export type CoreCompositionEvent = Readonly<{
  outcome: CompositionOutcome;
  focus: CoreReplyFocus;
  required: readonly CoreReplyBlockId[];
  parts?: readonly Part[];
  rejection?: Rejection;
}>;

const SYSTEM_PROMPT = "Compose a concise bilingual insurance reply by ordering approved clause IDs. " +
  "For each clause, choose only from its own wordings list. Plain is direct, and conversational uses more natural local phrasing. " +
  "Use the specified locale and prioritize the focus. Choose the first clause from lead. " +
  "Include every required clause exactly once. Add an optional approved example only if useful. " +
  "Return only parts with id and wording. Never write any new text, facts, amounts or instructions.";

function parsePlan(value: unknown, blocks: readonly CoreReplyBlock[],
  required: readonly CoreReplyBlockId[], lead: readonly CoreReplyBlockId[]): Part[] | Rejection {
  if (!isRecord(value) || Object.keys(value).length !== 1 || !Array.isArray(value.parts)) return "invalid-shape";
  const parts: Part[] = [];
  const seen = new Set<CoreReplyBlockId>();
  if (value.parts.length > blocks.length) return "invalid-shape";
  for (const part of value.parts) {
    if (!isRecord(part) || !Object.hasOwn(part, "id") || !Object.hasOwn(part, "wording") ||
        Object.keys(part).length !== 2) return "invalid-shape";
    const block = blocks.find(({ id }) => id === part.id);
    const { wording } = part;
    if (!block || (wording !== "plain" && (wording !== "conversational" || block.conversational === undefined))) {
      return "unsupported-block-or-wording";
    }
    if (seen.has(block.id)) return "duplicate-block";
    seen.add(block.id);
    parts.push({ id: block.id, wording });
  }
  if (!required.every((id) => seen.has(id))) return "missing-required";
  if (!parts[0] || !lead.includes(parts[0].id)) return "invalid-order";
  return parts;
}

export class CoreReplyComposer {
  readonly #provider: ConversationProvider;
  readonly #timeoutMs: number;
  readonly #onOutcome?: (event: CoreCompositionEvent) => void;

  constructor(provider: ConversationProvider, options: {
    timeoutMs?: number;
    onOutcome?: (event: CoreCompositionEvent) => void;
  } = {}) {
    this.#provider = provider;
    this.#timeoutMs = options.timeoutMs ?? CORE_COMPOSITION_TIMEOUT_MS;
    if (!Number.isSafeInteger(this.#timeoutMs) || this.#timeoutMs < 1 || this.#timeoutMs > CORE_COMPOSITION_TIMEOUT_MS) {
      throw new Error("INVALID_COMPOSITION_BUDGET");
    }
    this.#onOutcome = options.onOutcome;
  }

  /** Returns only locally rendered approved strings. Undefined leaves delivery to the deterministic fallback. */
  async compose(brief: {
    locale: ReplyLocale; focus: CoreReplyFocus; blocks: readonly CoreReplyBlock[]; lead: readonly CoreReplyBlockId[];
  }, sessionRemainingMs: number, signal?: AbortSignal): Promise<string | undefined> {
    const { locale, focus, blocks, lead } = brief;
    const required = blocks.filter(({ optional }) => !optional).map(({ id }) => id);
    const observe = (outcome: CompositionOutcome, parts?: Part[], rejection?: Rejection) => {
      try { this.#onOutcome?.({ focus, required, outcome, parts, rejection }); }
      catch { /* Evaluation and diagnostic callbacks cannot control delivery. */ }
    };
    if (signal?.aborted || sessionRemainingMs < 1) {
      observe("interrupted");
      return;
    }
    const timeoutMs = Math.min(this.#timeoutMs, sessionRemainingMs);
    const timeout = AbortSignal.timeout(timeoutMs);
    const deadline = Date.now() + timeoutMs;
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const schema: ObjectSchema = {
      type: "object", additionalProperties: false, required: ["parts"], properties: {
        parts: { type: "array", items: {
          type: "object", additionalProperties: false, required: ["id", "wording"], properties: {
            id: { type: "string", enum: blocks.map(({ id }) => id) },
            wording: { type: "string", enum: ["plain", "conversational"] }
          }
        } }
      }
    };
    const input = JSON.stringify({ locale, focus, lead, blocks: blocks.map(({ id, optional, conversational }) => ({
      id, required: !optional, wordings: conversational === undefined ? ["plain"] : ["plain", "conversational"]
    })) });
    let onAbort = () => {};
    const stopped = new Promise<never>((_, reject) => {
      onAbort = () => reject(combined.reason);
      combined.addEventListener("abort", onAbort, { once: true });
    });
    try {
      const output = await Promise.race([stopped, Promise.resolve().then(() => {
        combined.throwIfAborted();
        return this.#provider.infer({
          stage: "compose", schema, messages: [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: input }],
          maxOutputTokens: CORE_COMPOSITION_MAX_OUTPUT_TOKENS, timeoutMs
        }, combined);
      })]);
      combined.throwIfAborted();
      if (Date.now() >= deadline) throw new InferenceDeadlineError();
      const parts = parsePlan(output, blocks, required, lead);
      if (typeof parts === "string") {
        observe("fallback-invalid-plan", undefined, parts);
        return;
      }
      const answer = parts.map(({ id, wording }) => blocks.find((block) => block.id === id)?.[wording]).join(" ");
      observe("composed", parts);
      return answer;
    } catch (error) {
      if (signal?.aborted) observe("interrupted");
      else if (timeout.aborted || error instanceof InferenceDeadlineError) observe("fallback-timeout");
      else if (error instanceof InvalidInferenceOutputError) observe("fallback-invalid-plan", undefined, "adapter-rejected-output");
      else observe("fallback-provider-error");
      return;
    } finally {
      combined.removeEventListener("abort", onAbort);
    }
  }
}
