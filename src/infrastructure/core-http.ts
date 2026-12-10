import { addAbortListener } from "node:events";
import { isIPv4 } from "node:net";
import { CoreReadError, type CoreDiagnosticStep } from "../ports/core-member.ts";
import { readHttpJson } from "./read-http-json.ts";

export function parseCoreUtc(value: unknown): number {
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/.test(value)) return NaN;
  const timestamp = Date.parse(value);
  // Date.parse can roll an impossible calendar date into the following month.
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 19) === value.slice(0, 19)
    ? timestamp : NaN;
}

export function coreOrigin(input: string): string {
  try {
    const url = new URL(input);
    const [first, second] = url.hostname.split(".").map(Number);
    const allowedHost = url.hostname === "127.0.0.1" || first === 10 ||
      first === 172 && second >= 16 && second <= 31 || first === 192 && second === 168;
    if (isIPv4(url.hostname) && allowedHost && (url.protocol === "http:" || url.protocol === "https:") &&
        (input === url.origin || input === url.origin + "/")) return url.origin;
  } catch {
    // Some URL parser errors contain the original input.
  }
  throw new Error("CORE_CONFIG_REJECTED");
}

export function awaitCore<T>(operation: Promise<T>, signal: AbortSignal, step?: CoreDiagnosticStep): Promise<T> {
  let listener: ReturnType<typeof addAbortListener> | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    listener = addAbortListener(signal, () => reject(new CoreReadError(
      "CORE_CANCELLED", step ? { step, upstreamStatus: null, reason: "cancelled" } : undefined
    )));
  });
  return Promise.race([operation, interrupted]).finally(() => listener?.[Symbol.dispose]());
}

export async function coreDeadline<T>(
  timeoutMs: number, caller: AbortSignal | undefined, operation: (signal: AbortSignal, ensureOpen: () => void) => Promise<T>,
  step?: CoreDiagnosticStep
): Promise<T> {
  const startedAt = performance.now();
  const elapsedMs = () => Math.max(0, Math.round(performance.now() - startedAt));
  if (caller?.aborted) {
    throw new CoreReadError("CORE_CANCELLED", step ? { step, upstreamStatus: null, elapsedMs: 0, reason: "cancelled" } : undefined);
  }
  const end = startedAt + timeoutMs;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
  const ensureOpen = () => {
    if (caller?.aborted) {
      throw new CoreReadError("CORE_CANCELLED", step ? { step, upstreamStatus: null, elapsedMs: elapsedMs(), reason: "cancelled" } : undefined);
    }
    if (timeout.aborted || performance.now() >= end) {
      throw new CoreReadError("CORE_TIMEOUT", step ? { step, upstreamStatus: null, elapsedMs: elapsedMs(), reason: "timeout" } : undefined);
    }
  };
  try {
    const result = await awaitCore(operation(signal, ensureOpen), signal, step);
    ensureOpen();
    return result;
  } catch (error) {
    if (caller?.aborted) {
      if (error instanceof CoreReadError && error.code === "CORE_CANCELLED" && error.diagnostic) throw error;
      throw new CoreReadError("CORE_CANCELLED", step ? { step, upstreamStatus: null, elapsedMs: elapsedMs(), reason: "cancelled" } : undefined);
    }
    if (timeout.aborted || performance.now() >= end) {
      if (error instanceof CoreReadError && error.code === "CORE_TIMEOUT" && error.diagnostic) throw error;
      const upstreamStatus = error instanceof CoreReadError ? error.diagnostic?.upstreamStatus ?? null : null;
      throw new CoreReadError("CORE_TIMEOUT", step ? { step, upstreamStatus, elapsedMs: elapsedMs(), reason: "timeout" } : undefined);
    }
    if (error instanceof CoreReadError) throw error;
    throw new CoreReadError("CORE_UNAVAILABLE", step ? { step, upstreamStatus: null, elapsedMs: elapsedMs(), reason: "network-error" } : undefined);
  }
}

export async function requestCore(
  transport: typeof fetch, origin: string, path: string, body: unknown, token: string | undefined, signal: AbortSignal,
  step?: CoreDiagnosticStep
): Promise<{ status: number; value?: unknown; elapsedMs: number }> {
  const startedAt = performance.now();
  const elapsedMs = () => Math.max(0, Math.round(performance.now() - startedAt));
  if (signal.aborted) {
    throw new CoreReadError("CORE_CANCELLED", step ? { step, upstreamStatus: null, elapsedMs: 0, reason: "cancelled" } : undefined);
  }
  const headers = new Headers({ accept: "application/json" });
  if (token) headers.set("authorization", "Bearer " + token);
  if (body !== undefined) headers.set("content-type", "application/json");
  let response: Response;
  try {
    response = await transport(origin + path, {
      method: body === undefined ? "GET" : "POST",
      headers, body: body === undefined ? undefined : JSON.stringify(body), signal, redirect: "error", cache: "no-store"
    });
  } catch {
    if (signal.aborted) {
      throw new CoreReadError("CORE_CANCELLED", step ? { step, upstreamStatus: null, elapsedMs: elapsedMs(), reason: "cancelled" } : undefined);
    }
    throw new CoreReadError("CORE_UNAVAILABLE", step ? { step, upstreamStatus: null, elapsedMs: elapsedMs(), reason: "network-error" } : undefined);
  }
  if (signal.aborted || response.status !== 200) {
    void response.body?.cancel().catch(() => {});
    if (signal.aborted) {
      throw new CoreReadError("CORE_CANCELLED", step ? { step, upstreamStatus: response.status, elapsedMs: elapsedMs(), reason: "cancelled" } : undefined);
    }
    return { status: response.status, elapsedMs: elapsedMs() };
  }
  if (response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    void response.body?.cancel().catch(() => {});
    throw new CoreReadError("INVALID_CORE_RESPONSE", step ? { step, upstreamStatus: 200, elapsedMs: elapsedMs(), reason: "content-type" } : undefined);
  }
  try {
    return { status: 200, value: await readHttpJson(response, signal), elapsedMs: elapsedMs() };
  } catch (error) {
    if (signal.aborted) {
      throw new CoreReadError("CORE_CANCELLED", step ? { step, upstreamStatus: 200, elapsedMs: elapsedMs(), reason: "cancelled" } : undefined);
    }
    const reason = error instanceof Error && error.message === "HTTP_RESPONSE_TOO_LARGE" ? "payload-too-large" :
      error instanceof Error && error.message === "INVALID_HTTP_RESPONSE" ? "empty-body" :
      error instanceof SyntaxError ? "json-body" : "read-body";
    throw new CoreReadError("INVALID_CORE_RESPONSE", step ? { step, upstreamStatus: 200, elapsedMs: elapsedMs(), reason } : undefined);
  }
}
