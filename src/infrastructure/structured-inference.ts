import type { InferenceRequest } from "../ports/conversation-inference.ts";
import { isRecord } from "../record-validation.ts";

export type InferencePrice = Readonly<{ input: number; cached: number; write30m: number; write12h: number; output: number }>;
export type InferenceUsage = Readonly<{
  input: number; cached: number; output: number; reasoning?: number; cacheWritten?: number; cost: number;
}>;
export type CommercialAttempt = Readonly<{
  stage: NonNullable<InferenceRequest["stage"]>; latencyMs: number;
  outcome: "completed" | "failed" | "incomplete" | "aborted";
  usage?: InferenceUsage; reservedUsd: number; returnedModel?: string; providerRequestId?: string;
}>;
export const USD_NANOS = 1_000_000_000;
export const MAX_TEXT_UNITS = 6144;
export const IMAGE_UNITS = 8192;
export const MAX_OUTPUT_TOKENS = 1024;
export const INFERENCE_STAGES = ["interpret", "ground", "compose", "transcribe", "clinical"] as const;
export const nonnegativeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export function validateInference(request: InferenceRequest) {
  const { stage, messages, timeoutMs, maxOutputTokens, imagePng } = request;
  const [system, ...input] = messages;
  if (!stage || !INFERENCE_STAGES.includes(stage) || system?.role !== "system" || input.length < 1 || input.length > 7 ||
      input.at(-1)?.role !== "user" || input.some(({ role }) => role !== "user" && role !== "assistant") ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || !Number.isInteger(maxOutputTokens) ||
      maxOutputTokens < 1 || maxOutputTokens > MAX_OUTPUT_TOKENS ||
      (stage === "transcribe" ? !imagePng || !validImage(imagePng) || input.length !== 1 : imagePng !== undefined)) {
    throw new Error("INVALID_INFERENCE_REQUEST");
  }
  return { stage, system: system.content, input };
}

function validImage(image: Uint8Array) {
  const bytes = Buffer.from(image.buffer, image.byteOffset, image.byteLength);
  if (bytes.length < 24 || bytes.length > 3_750_000 ||
      bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" || bytes.toString("ascii", 12, 16) !== "IHDR") return false;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  return width > 0 && height > 0 && width <= 4096 && height <= 4096 && width * height <= 4_000_000;
}

export function safeRequestId(id: string | null): string | undefined {
  return id && /^[A-Za-z0-9_-]{1,120}$/u.test(id) ? id : undefined;
}

// The conversation protocol uses a strict object with string and array fields.
export function matchesSchema(value: unknown, schema: object): boolean {
  if (!isRecord(schema)) return false;
  if (schema.type === "string") {
    return typeof value === "string" && (!Array.isArray(schema.enum) || schema.enum.includes(value)) &&
      (typeof schema.maxLength !== "number" || value.length <= schema.maxLength);
  }
  if (schema.type === "array") {
    const { items } = schema;
    return Array.isArray(value) && isRecord(items) &&
      (typeof schema.minItems !== "number" || value.length >= schema.minItems) &&
      (typeof schema.maxItems !== "number" || value.length <= schema.maxItems) &&
      value.every((item) => matchesSchema(item, items));
  }
  const { properties, required } = schema;
  return schema.type === "object" && schema.additionalProperties === false && isRecord(value) &&
    isRecord(properties) && Array.isArray(required) && Object.keys(value).length === required.length &&
    required.every((key) => typeof key === "string" && Object.hasOwn(value, key) && Object.hasOwn(properties, key) &&
      isRecord(properties[key]) && matchesSchema(value[key], properties[key]));
}
