import { isRecord, SHA256 } from "../document-scanner/contract.ts";
import type { ClinicalSummaryProvider, SummaryInput } from "./contract.ts";

const ENDPOINT = "http://127.0.0.1:11434";
const MODEL = "qwen3:4b-instruct";
const RESPONSE_LIMIT = 128 * 1024;
const fieldOrder = { requestedService: 0, documentedConcern: 1, documentDate: 2 };

export class FixtureSummaryProvider implements ClinicalSummaryProvider {
  async propose({ facts }: SummaryInput) {
    return { orderedFactIds: [...facts].sort((a, b) => fieldOrder[a.field] - fieldOrder[b.field]).map(fact => fact.id) };
  }
}

export class OllamaSummaryProvider implements ClinicalSummaryProvider {
  #fetcher: typeof fetch;

  constructor(fetcher: typeof fetch = fetch) {
    this.#fetcher = fetcher;
  }

  async propose({ locale, facts }: SummaryInput, signal: AbortSignal): Promise<unknown> {
    const tags = await this.#read("/api/tags", signal);
    const model = isRecord(tags) && Array.isArray(tags.models) ?
      tags.models.find((entry: unknown) => isRecord(entry) && entry.name === MODEL) as unknown : null;
    if (!isRecord(model) || model.remote_model || model.remote_host || typeof model.size !== "number" || model.size <= 0 ||
        !isRecord(model.details) || model.details.format !== "gguf" ||
        typeof model.digest !== "string" || !SHA256.test(model.digest)) throw new Error("LOCAL_MODEL_UNAVAILABLE");
    const running = await this.#read("/api/ps", signal);
    if (!isRecord(running) || !Array.isArray(running.models) || running.models.length !== 0) {
      throw new Error("LOCAL_RUNTIME_UNAVAILABLE");
    }

    const ids = facts.map(fact => fact.id);
    const result = await this.#read("/api/generate", signal, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: MODEL, stream: false, keep_alive: 0, think: false,
        options: { temperature: 0, num_ctx: 2048, num_predict: 192 },
        prompt: "Arrange the supplied fact IDs for review. Prioritize requestedService, then documentedConcern, then documentDate. " +
          "Return only an orderedFactIds array containing each supplied ID exactly once. " + JSON.stringify({ locale, facts }),
        format: { type: "object", required: ["orderedFactIds"], additionalProperties: false, properties: {
          orderedFactIds: { type: "array", minItems: ids.length, maxItems: ids.length, items: { type: "string", enum: ids } }
        } }
      })
    });
    if (!isRecord(result) || result.done !== true || result.done_reason !== "stop" ||
        result.model !== MODEL || typeof result.response !== "string") throw new Error("INVALID_LOCAL_RESPONSE");
    return JSON.parse(result.response) as unknown;
  }

  async #read(path: "/api/tags" | "/api/ps" | "/api/generate", signal: AbortSignal,
    init?: RequestInit): Promise<unknown> {
    const response = await this.#fetcher(ENDPOINT + path, { ...init, signal, redirect: "error" });
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {});
      throw new Error("LOCAL_PROVIDER_UNAVAILABLE");
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        signal.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > RESPONSE_LIMIT) throw new Error("INVALID_LOCAL_RESPONSE");
        chunks.push(value);
      }
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) as unknown;
    } finally {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}
