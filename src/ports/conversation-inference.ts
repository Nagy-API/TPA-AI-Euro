export type InferenceMessage = Readonly<{ role: "system" | "user" | "assistant"; content: string }>;
export type ObjectSchema = Readonly<{
  type: "object";
  properties: Record<string, object>;
  required: readonly string[];
  additionalProperties: false;
}>;
export type InferenceRequest = Readonly<{
  stage?: "interpret" | "ground" | "compose" | "transcribe" | "clinical";
  imagePng?: Uint8Array;
  messages: readonly InferenceMessage[];
  schema: ObjectSchema;
  timeoutMs: number;
  maxOutputTokens: number;
}>;

/** Structured inference boundary. TPA validates the returned value before using it. */
export interface ConversationProvider {
  infer(request: InferenceRequest, signal: AbortSignal): Promise<unknown>;
}

export class InferenceDeadlineError extends Error {}
/** The provider returned an attempt, but its generated output failed validation. */
export class InvalidInferenceOutputError extends Error {}
