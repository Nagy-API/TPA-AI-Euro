import { readInferenceJson } from "./infrastructure/read-inference-json.ts";
import { IMAGE_UNITS, MAX_TEXT_UNITS, USD_NANOS, matchesSchema, nonnegativeInteger, safeRequestId, validateInference,
  type CommercialAttempt, type InferencePrice, type InferenceUsage } from "./infrastructure/structured-inference.ts";
import { InferenceDeadlineError, InvalidInferenceOutputError, type ConversationProvider, type InferenceRequest } from "./ports/conversation-inference.ts";
import { isRecord } from "./record-validation.ts";

export const HAIKU_MODEL = "claude-haiku-5-5";
export const MESSAGES_URL = "https://api.anthropic.com/v1/messages";
export const MESSAGES_VERSION = "2026-10-21";

function parseUsage(value: unknown, price: InferencePrice, maxInput: number, maxOutput: number): InferenceUsage {
  if (!isRecord(value)) throw new Error("ANTHROPIC_INVALID_USAGE");
  const { input_tokens: uncached, output_tokens: output, cache_creation: creation, output_tokens_details: details,
    server_tool_use: tools } = value;
  const cached = value.cache_read_input_tokens ?? 0;
  const writes = value.cache_creation_input_tokens ?? 0;
  const thinking = isRecord(details) ? details.thinking_tokens : undefined;
  if (!nonnegativeInteger(uncached) || !nonnegativeInteger(output) || !nonnegativeInteger(cached) ||
      !nonnegativeInteger(writes) || details != null && !isRecord(details) ||
      (thinking != null && (!nonnegativeInteger(thinking) || thinking > output)) ||
      value.service_tier !== "standard" || ![undefined, null, "standard"].includes(value.speed as string) ||
      ![undefined, null, "global"].includes(value.inference_geo as string) ||
      tools != null && (!isRecord(tools) || Object.values(tools).some((count) => count !== 0))) {
    throw new Error("ANTHROPIC_INVALID_USAGE");
  }
  const input = uncached + cached + writes;
  if (input > maxInput || output > maxOutput) throw new Error("ANTHROPIC_UNEXPECTED_USAGE");
  let shortWrites = 0;
  if (creation != null) {
    if (!isRecord(creation)) throw new Error("ANTHROPIC_INVALID_USAGE");
    const { ephemeral_5m_input_tokens: short, ephemeral_1h_input_tokens: long } = creation;
    if (!nonnegativeInteger(short) || !nonnegativeInteger(long) || short + long !== writes) {
      throw new Error("ANTHROPIC_INVALID_USAGE");
    }
    shortWrites = short;
  }
  return { input, cached, cacheWritten: writes, output, reasoning: typeof thinking === "number" ? thinking : undefined,
    cost: uncached * price.input + cached * price.cached + shortWrites * price.write30m +
      (writes - shortWrites) * price.write12h + output * price.output };
}

function outputValue(response: Record<string, unknown>, schema: object): unknown {
  if (response.type !== "message" || response.role !== "assistant" || response.stop_reason !== "end_turn" ||
      !Array.isArray(response.content) || response.content.some((block) =>
        !isRecord(block) || !["text", "thinking", "redacted_thinking"].includes(String(block.type)))) {
    throw new Error("ANTHROPIC_INVALID_OUTPUT");
  }
  const text = response.content.filter((block) => block.type === "text");
  if (text.length !== 1 || typeof text[0].text !== "string") throw new Error("ANTHROPIC_INVALID_OUTPUT");
  try {
    const value: unknown = JSON.parse(text[0].text);
    if (!matchesSchema(value, schema)) throw new Error();
    return value;
  } catch {
    throw new InvalidInferenceOutputError("ANTHROPIC_INVALID_OUTPUT");
  }
}

type Options = {
  fetcher: typeof fetch; price: InferencePrice;
  onAttempt: (event: CommercialAttempt) => void; reserve?: (nanos: number) => () => void;
};

export class AnthropicMessagesProvider implements ConversationProvider {
  readonly #key: string;
  readonly #options: Options;

  constructor(key: string, options: Options) {
    if (!/^[!-~]+$/u.test(key) || typeof options.fetcher !== "function") throw new Error("ANTHROPIC_INVALID_CONFIGURATION");
    this.#key = key;
    this.#options = options;
  }

  async infer(request: InferenceRequest, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted();
    const { stage, system, input } = validateInference(request);
    const { imagePng, schema, timeoutMs, maxOutputTokens } = request;
    const { price, fetcher, onAttempt, reserve } = this.#options;
    const output_config = { effort: "low", format: { type: "json_schema", schema } };
    const textUnits = Buffer.byteLength(JSON.stringify({ system, messages: input, output_config })) + 256;
    if (textUnits > MAX_TEXT_UNITS) throw new Error("ANTHROPIC_INPUT_BUDGET_EXCEEDED");
    const inputReservation = textUnits + (imagePng ? IMAGE_UNITS : 0);
    const reserved = inputReservation * price.write12h + maxOutputTokens * price.output;
    const messages = imagePng ? [{ role: "user", content: [
      { type: "text", text: input[0].content },
      { type: "image", source: { type: "base64", media_type: "image/png", data: Buffer.from(imagePng).toString("base64") } }
    ] }] : input;
    const timeout = AbortSignal.timeout(Math.min(timeoutMs, 20_000));
    const requestSignal = AbortSignal.any([signal, timeout]);
    requestSignal.throwIfAborted();
    const started = performance.now();
    const release = reserve?.(reserved);
    let outcome: CommercialAttempt["outcome"] = "failed";
    let usage: InferenceUsage | undefined;
    let returnedModel: string | undefined;
    let providerRequestId: string | undefined;
    try {
      let data: unknown;
      try {
        const response = await fetcher(MESSAGES_URL, { method: "POST", redirect: "error", signal: requestSignal,
          headers: { "authorization": "Bearer " + this.#key, "anthropic-version": MESSAGES_VERSION,
            "content-type": "application/json" },
          body: JSON.stringify({ model: HAIKU_MODEL, system, messages, max_tokens: maxOutputTokens,
            output_config, thinking: { type: "adaptive" }, service_tier: "standard_only", inference_geo: "global",
            stream: false }) });
        providerRequestId = safeRequestId(response.headers.get("request-id"));
        if (!response.ok) {
          void response.body?.cancel().catch(() => {});
          throw new Error("ANTHROPIC_HTTP_ERROR");
        }
        data = await readInferenceJson(response, requestSignal);
      } catch {
        if (requestSignal.aborted) {
          outcome = "aborted";
          if (timeout.aborted && !signal.aborted) throw new InferenceDeadlineError();
          throw new Error("ANTHROPIC_ABORTED");
        }
        throw new Error("ANTHROPIC_TRANSPORT_ERROR");
      }
      if (!isRecord(data)) throw new Error("ANTHROPIC_INVALID_OUTPUT");
      returnedModel = typeof data.model === "string" ? safeRequestId(data.model) : undefined;
      if (data.model !== HAIKU_MODEL) throw new Error("ANTHROPIC_UNEXPECTED_MODEL");
      usage = parseUsage(data.usage, price, inputReservation, maxOutputTokens);
      if (data.stop_reason === "max_tokens" || data.stop_reason === "refusal") outcome = "incomplete";
      const value = outputValue(data, schema);
      outcome = "completed";
      return value;
    } finally {
      release?.();
      onAttempt({ stage, outcome, returnedModel, providerRequestId, latencyMs: Math.round(performance.now() - started),
        usage, reservedUsd: reserved / USD_NANOS });
    }
  }
}
