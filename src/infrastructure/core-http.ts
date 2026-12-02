import { addAbortListener } from "node:events";
import { isIPv4 } from "node:net";
import { CoreReadError } from "../ports/core-member.ts";
import { readHttpJson } from "./read-http-json.ts";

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

export function awaitCore<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  let listener: ReturnType<typeof addAbortListener> | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    listener = addAbortListener(signal, () => reject(new CoreReadError("CORE_CANCELLED")));
  });
  return Promise.race([operation, interrupted]).finally(() => listener?.[Symbol.dispose]());
}

export async function coreDeadline<T>(
  timeoutMs: number, caller: AbortSignal | undefined, operation: (signal: AbortSignal, ensureOpen: () => void) => Promise<T>
): Promise<T> {
  if (caller?.aborted) throw new CoreReadError("CORE_CANCELLED");
  const end = performance.now() + timeoutMs;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
  const ensureOpen = () => {
    if (caller?.aborted) throw new CoreReadError("CORE_CANCELLED");
    if (timeout.aborted || performance.now() >= end) throw new CoreReadError("CORE_TIMEOUT");
  };
  try {
    const result = await awaitCore(operation(signal, ensureOpen), signal);
    ensureOpen();
    return result;
  } catch (error) {
    ensureOpen();
    throw error instanceof CoreReadError ? error : new CoreReadError("CORE_UNAVAILABLE");
  }
}

export async function requestCore(
  transport: typeof fetch, origin: string, path: string, body: unknown, token: string | undefined, signal: AbortSignal
): Promise<{ status: number; value?: unknown }> {
  if (signal.aborted) throw new CoreReadError("CORE_CANCELLED");
  const headers = new Headers({ accept: "application/json" });
  if (token) headers.set("authorization", "Bearer " + token);
  if (body !== undefined) headers.set("content-type", "application/json");
  const response = await transport(origin + path, {
    method: body === undefined ? "GET" : "POST",
    headers, body: body === undefined ? undefined : JSON.stringify(body), signal, redirect: "error", cache: "no-store"
  });
  if (signal.aborted || response.status !== 200) {
    void response.body?.cancel().catch(() => {});
    if (signal.aborted) throw new CoreReadError("CORE_CANCELLED");
    return { status: response.status };
  }
  try {
    if (response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
      void response.body?.cancel().catch(() => {});
      throw new CoreReadError("INVALID_CORE_RESPONSE");
    }
    return { status: 200, value: await readHttpJson(response, signal) };
  } catch {
    throw new CoreReadError("INVALID_CORE_RESPONSE");
  }
}
