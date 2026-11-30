import { InferenceDeadlineError, type ConversationProvider, type InferenceRequest } from "../ports/conversation-inference.ts";
import { isRecord } from "../record-validation.ts";
import { readInferenceJson } from "./read-inference-json.ts";

const HUB_URL = "http://127.0.0.1:8000/v1/inference";
const LOCAL_PROFILES = ["local-instruct", "local-general"];
export const DEFAULT_HUB_PROFILE = "local-instruct";

export function assertLocalHubProfile(profile: string): void {
  if (!LOCAL_PROFILES.includes(profile)) throw new Error("HUB_PROFILE_NOT_LOCAL");
}

export class HubConversationProvider implements ConversationProvider {
  private readonly profile: string;
  private readonly fetcher: typeof fetch;

  constructor(profile = DEFAULT_HUB_PROFILE, fetcher: typeof fetch = fetch) {
    assertLocalHubProfile(profile);
    this.profile = profile;
    this.fetcher = fetcher;
  }

  async infer({ messages, schema, timeoutMs, maxOutputTokens }: InferenceRequest, signal: AbortSignal): Promise<unknown> {
    try {
      signal.throwIfAborted();
      const response = await this.fetcher(HUB_URL, {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        redirect: "error",
        signal,
        body: JSON.stringify({ profile: this.profile, messages, timeoutMs, maxOutputTokens, thinking: "off",
          output: { kind: "json", schema } })
      });
      const value = await readInferenceJson(response, signal);
      if (!response.ok) {
        if (response.status === 504 && isRecord(value) && isRecord(value.error) && value.error.code === "DEADLINE_EXCEEDED") {
          throw new InferenceDeadlineError();
        }
        throw new Error("HUB_UNAVAILABLE");
      }
      if (!isRecord(value) || value.profile !== this.profile || !isRecord(value.output) ||
          value.output.kind !== "json" || Object.keys(value.output).length !== 2 || !Object.hasOwn(value.output, "value")) {
        throw new Error("HUB_INVALID_RESPONSE");
      }
      return value.output.value;
    } catch (error) {
      if (error instanceof InferenceDeadlineError) throw error;
      throw new Error("HUB_UNAVAILABLE");
    }
  }
}
