import type { CoreServiceAuth } from "../ports/core-member.ts";
import { CoreReadError } from "../ports/core-member.ts";
import { isRecord } from "../record-validation.ts";
import { awaitCore, coreDeadline, coreOrigin, requestCore } from "./core-http.ts";

type StaffToken = Readonly<{ token: string; expiresAt: number }>;
/** Normalized credentials supplied by a verified response decoder, independent of the wire DTO. */
export type DecodeStaffLogin = (value: unknown) => Readonly<{ token: string; role: string; expiresAt: number }>;

export class CoreStaffLogin implements CoreServiceAuth {
  readonly #origin: string;
  readonly #credentials: Readonly<{ username: string; password: string }>;
  readonly #transport: typeof fetch;
  readonly #decode: DecodeStaffLogin;
  #cached?: StaffToken;
  #pending?: Promise<StaffToken>;

  constructor(origin: string, username: string, password: string, decode: DecodeStaffLogin, transport = fetch) {
    this.#origin = coreOrigin(origin);
    if (!username.trim() || !password) {
      throw new Error("CORE_CONFIG_REJECTED");
    }
    this.#credentials = Object.freeze({ username, password });
    this.#decode = decode;
    this.#transport = transport;
  }

  async accessToken(signal: AbortSignal): Promise<string> {
    if (signal.aborted) throw new CoreReadError("CORE_CANCELLED");
    if (this.#cached && this.#cached.expiresAt > Date.now() + 5000) return this.#cached.token;
    this.#pending ??= this.#login().finally(() => { this.#pending = undefined; });
    const granted = await awaitCore(this.#pending, signal);
    return granted.token;
  }

  invalidate(token: string): void {
    if (this.#cached?.token === token) this.#cached = undefined;
  }

  async #login(): Promise<StaffToken> {
    try {
      const credential = await coreDeadline(5000, undefined, async (signal) => {
        const result = await requestCore(this.#transport, this.#origin, "/api/Auth/staff-login", this.#credentials, undefined, signal);
        if (signal.aborted || result.status !== 200) throw new CoreReadError("CORE_AUTH_UNAVAILABLE");
        const normalized = this.#decode(result.value);
        if (!isRecord(normalized) || normalized.role !== "AiOrchestrator" || typeof normalized.token !== "string" ||
            normalized.token.length > 8192 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(normalized.token) ||
            !Number.isSafeInteger(normalized.expiresAt) || normalized.expiresAt <= Date.now()) {
          throw new CoreReadError("CORE_AUTH_UNAVAILABLE");
        }
        return { token: normalized.token, expiresAt: normalized.expiresAt };
      });
      this.#cached = credential;
      return credential;
    } catch (error) {
      if (error instanceof CoreReadError && error.code === "CORE_TIMEOUT") throw error;
      throw new CoreReadError("CORE_AUTH_UNAVAILABLE");
    }
  }
}
