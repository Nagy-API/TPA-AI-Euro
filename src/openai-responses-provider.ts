import { readInferenceJson } from "./infrastructure/read-inference-json.ts";
import { IMAGE_UNITS, MAX_TEXT_UNITS, USD_NANOS, matchesSchema, nonnegativeInteger, safeRequestId, validateInference,
  type CommercialAttempt, type InferencePrice, type InferenceUsage } from "./infrastructure/structured-inference.ts";
import { InferenceDeadlineError, InvalidInferenceOutputError, type ConversationProvider, type InferenceRequest } from "./ports/conversation-inference.ts";
import { isRecord } from "./record-validation.ts";

export const OPENAI_MODEL = "gpt-6.2-sol";
export const LUNA_MODEL = "gpt-6-luna";
export const OPENAI_MAX_OUTPUT_TOKENS = 1024;
export const OPENAI_MAX_INPUT_TOKENS = 6144;
export const OPENAI_MAX_REQUESTS = 240;
export const OPENAI_MAX_USD = 5;

export const RESPONSES_URL = "https://api.openai.com/v1/responses";
// USD per million tokens on 2026-11-28, represented as nanos per token.
const STUB_PRICE = { input: 2000, cached: 100, write30m: 2500, write12h: 5000, output: 10_000 };
export type ResponsesPrice = InferencePrice;

type Options = Readonly<{
  fetcher: typeof fetch;
  model?: string;
  price?: ResponsesPrice;
  reserve?: (nanos: number) => () => void;
  maxRequests?: number;
  maxUsd?: number;
  onAttempt?: (event: CommercialAttempt) => void;
}>;

function parseUsage(value: unknown, price: ResponsesPrice): InferenceUsage | undefined {
  if (!isRecord(value) || !nonnegativeInteger(value.input_tokens) || !nonnegativeInteger(value.output_tokens) ||
      !isRecord(value.input_tokens_details) || !isRecord(value.output_tokens_details)) return;
  const input = value.input_tokens;
  const output = value.output_tokens;
  const inputDetails = value.input_tokens_details;
  const cached = inputDetails.cached_tokens;
  const reasoning = value.output_tokens_details.reasoning_tokens;
  if (!nonnegativeInteger(cached) || !nonnegativeInteger(reasoning) || cached > input || reasoning > output) return;

  // Missing write breakdown is billed conservatively at the highest documented input rate.
  const writes = inputDetails.cache_write_tokens;
  const writeDetails = inputDetails.cache_write_tokens_details;
  let inputCost = (input - cached) * price.write12h + cached * price.cached;
  if (writes != null && (!nonnegativeInteger(writes) || writes > input - cached)) return;
  if (nonnegativeInteger(writes)) {
    const short = isRecord(writeDetails) ? writeDetails.ttl_30m_tokens : undefined;
    const long = isRecord(writeDetails) ? writeDetails.ttl_12h_tokens : undefined;
    const shortWrites = nonnegativeInteger(short) && nonnegativeInteger(long) && short + long === writes ? short : 0;
    inputCost = (input - cached - writes) * price.input + cached * price.cached +
      shortWrites * price.write30m + (writes - shortWrites) * price.write12h;
  }
  return { input, cached, output, reasoning, cacheWritten: typeof writes === "number" ? writes : undefined,
    cost: inputCost + output * price.output };
}

function outputValue(response: Record<string, unknown>): unknown {
  if (response.status !== "completed" || response.error != null || response.incomplete_details != null ||
      !Array.isArray(response.output) || response.output.some((item) =>
        !isRecord(item) || (item.type !== "reasoning" && item.type !== "message"))) {
    throw new Error("OPENAI_INVALID_OUTPUT");
  }
  const messages = response.output.filter((item) => item.type === "message");
  if (messages.length !== 1) throw new Error("OPENAI_INVALID_OUTPUT");
  const message = messages[0];
  if (message.role !== "assistant" || message.status !== "completed" || !Array.isArray(message.content) ||
      message.content.length !== 1) throw new Error("OPENAI_INVALID_OUTPUT");
  const content = message.content[0];
  if (!isRecord(content) || content.type !== "output_text" || typeof content.text !== "string") {
    throw new Error("OPENAI_INVALID_OUTPUT");
  }
  try {
    return JSON.parse(content.text) as unknown;
  } catch {
    throw new InvalidInferenceOutputError("OPENAI_INVALID_OUTPUT");
  }
}

/** A run-scoped transport. Only the synthetic evaluator constructs it with real fetch. */
export class OpenAIResponsesProvider implements ConversationProvider {
  private readonly apiKey: string;
  private readonly fetcher: typeof fetch;
  private readonly model: string;
  private readonly price: ResponsesPrice;
  private readonly reserve?: Options["reserve"];
  private readonly maxRequests: number;
  private readonly maxCost: number;
  private readonly onAttempt?: Options["onAttempt"];
  private requests = 0;
  private estimatedCost = 0;
  private inputTokens = 0;
  private cachedTokens = 0;
  private outputTokens = 0;
  private reasoningTokens = 0;
  private stopReason?: string;

  constructor(apiKey: string, options: Options) {
    if (typeof options?.fetcher !== "function") throw new Error("OPENAI_TRANSPORT_REQUIRED");
    const maxRequests = options.maxRequests ?? OPENAI_MAX_REQUESTS;
    const maxUsd = options.maxUsd ?? OPENAI_MAX_USD;
    if (!/^[!-~]+$/.test(apiKey) || !Number.isInteger(maxRequests) || maxRequests < 1 ||
        maxRequests > OPENAI_MAX_REQUESTS || !Number.isFinite(maxUsd) || maxUsd <= 0 || maxUsd > OPENAI_MAX_USD) {
      throw new Error("OPENAI_INVALID_CONFIGURATION");
    }
    this.apiKey = apiKey;
    this.fetcher = options.fetcher;
    this.model = options.model ?? OPENAI_MODEL;
    this.price = options.price ?? STUB_PRICE;
    this.reserve = options.reserve;
    this.maxRequests = maxRequests;
    this.maxCost = Math.floor(maxUsd * USD_NANOS);
    this.onAttempt = options.onAttempt;
  }

  summary() {
    return { model: this.model, requests: this.requests, estimatedUsd: this.estimatedCost / USD_NANOS,
      inputTokens: this.inputTokens, cachedTokens: this.cachedTokens, outputTokens: this.outputTokens,
      reasoningTokens: this.reasoningTokens, stopReason: this.stopReason };
  }

  async infer(request: InferenceRequest, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted();
    const { schema, timeoutMs, maxOutputTokens, imagePng } = request;
    const { stage, system: instructions, input } = (() => {
      try { return validateInference(request); }
      catch { throw new Error("OPENAI_INVALID_REQUEST"); }
    })();
    const format = { type: "json_schema", name: "tpa_" + stage, strict: true, schema };
    // Bound locally using UTF-8 bytes plus an allowance for provider message framing.
    const textUnits = Buffer.byteLength(JSON.stringify({ instructions, input, format })) + 256;
    if (textUnits > MAX_TEXT_UNITS) throw new Error("OPENAI_INPUT_BUDGET_EXCEEDED");
    const inputReservation = textUnits + (imagePng ? IMAGE_UNITS : 0);
    const wireInput = imagePng ? [{ role: "user", content: [
      { type: "input_text", text: input[0].content },
      { type: "input_image", image_url: "data:image/png;base64," + Buffer.from(imagePng).toString("base64"), detail: "high" }
    ] }] : input;
    const reserved = inputReservation * this.price.write12h + maxOutputTokens * this.price.output;
    if (this.stopReason || this.requests >= this.maxRequests || this.estimatedCost + reserved > this.maxCost) {
      this.stopReason ??= "budget";
      throw new Error("OPENAI_BUDGET_EXHAUSTED");
    }

    const started = performance.now();
    const timeout = AbortSignal.timeout(Math.min(timeoutMs, 20_000));
    const requestSignal = AbortSignal.any([signal, timeout]);
    requestSignal.throwIfAborted();
    const release = this.reserve?.(reserved);
    this.requests++;
    this.estimatedCost += reserved;
    let outcome: CommercialAttempt["outcome"] = "failed";
    let usage: InferenceUsage | undefined;
    let returnedModel: string | undefined;
    let providerRequestId: string | undefined;
    try {
      let response: unknown;
      try {
        const http = await this.fetcher(RESPONSES_URL, {
          method: "POST", redirect: "error", signal: requestSignal,
          headers: { "authorization": "Bearer " + this.apiKey, "content-type": "application/json" },
          body: JSON.stringify({ model: this.model, reasoning: { effort: this.model === LUNA_MODEL ? "low" : "medium" },
            service_tier: "default", instructions, input: wireInput, text: { format }, max_output_tokens: maxOutputTokens,
            store: false, background: false, stream: false, tools: [] })
        });
        providerRequestId = safeRequestId(http.headers.get("x-request-id"));
        if (!http.ok) {
          void http.body?.cancel().catch(() => {});
          throw new Error("OPENAI_HTTP_ERROR");
        }
        response = await readInferenceJson(http, requestSignal);
      } catch {
        if (requestSignal.aborted) {
          outcome = "aborted";
          if (timeout.aborted && !signal.aborted) throw new InferenceDeadlineError();
          throw new Error("OPENAI_ABORTED");
        }
        throw new Error("OPENAI_TRANSPORT_ERROR");
      }
      if (!isRecord(response)) throw new Error("OPENAI_INVALID_OUTPUT");
      returnedModel = typeof response.model === "string" ? safeRequestId(response.model) : undefined;
      if (response.model !== this.model || response.service_tier !== "default") {
        this.stopReason = "model-or-tier";
        throw new Error("OPENAI_UNEXPECTED_MODEL_OR_TIER");
      }
      returnedModel = this.model;
      const reported = response.usage;
      usage = parseUsage(reported, this.price);
      if (isRecord(reported) && (
        nonnegativeInteger(reported.input_tokens) && reported.input_tokens > inputReservation ||
        nonnegativeInteger(reported.output_tokens) && reported.output_tokens > maxOutputTokens
      )) {
        this.stopReason = "usage-over-reservation";
        usage = undefined;
        throw new Error("OPENAI_UNEXPECTED_USAGE");
      }
      if (!usage) {
        this.stopReason = "invalid-usage";
        throw new Error("OPENAI_UNEXPECTED_USAGE");
      }
      if (response.status === "incomplete") {
        outcome = "incomplete";
        if (isRecord(response.incomplete_details) && response.incomplete_details.reason === "max_output_tokens") {
          this.stopReason = "output-limit";
        }
        throw new Error("OPENAI_INCOMPLETE");
      }
      const value = outputValue(response);
      if (!matchesSchema(value, schema)) throw new InvalidInferenceOutputError("OPENAI_INVALID_OUTPUT");
      outcome = "completed";
      return value;
    } finally {
      if (usage) {
        this.inputTokens += usage.input;
        this.cachedTokens += usage.cached;
        this.outputTokens += usage.output;
        this.reasoningTokens += usage.reasoning ?? 0;
        this.estimatedCost += usage.cost - reserved;
      }
      release?.();
      this.onAttempt?.({ stage, latencyMs: Math.round(performance.now() - started), outcome, usage, returnedModel, providerRequestId,
        reservedUsd: reserved / USD_NANOS });
    }
  }
}
