import type { CoreServiceAuth } from "../ports/core-member.ts";
import { CoreReadError } from "../ports/core-member.ts";
import { decodeCoreAuth } from "./core-auth-response.ts";
import { awaitCore, coreDeadline, coreOrigin, requestCore } from "./core-http.ts";

type StaffToken = Readonly<{ token: string; expiresAt: number }>;

export class CoreStaffLogin implements CoreServiceAuth {
  readonly #origin: string;
  readonly #credentials: Readonly<{ username: string; password: string }>;
  readonly #transport: typeof fetch;
  #cached?: StaffToken;
  #pending?: Promise<StaffToken>;

  constructor(origin: string, username: string, password: string, transport = fetch) {
    this.#origin = coreOrigin(origin);
    if (!username.trim() || !password) {
      throw new Error("CORE_CONFIG_REJECTED");
    }
    this.#credentials = Object.freeze({ username, password });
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
        const result = await requestCore(this.#transport, this.#origin, "/api/Auth/staff-login", this.#credentials, undefined, signal, "staff-login");
        if (signal.aborted) {
          throw new CoreReadError("CORE_CANCELLED", { step: "staff-login", upstreamStatus: result.status, elapsedMs: result.elapsedMs, reason: "cancelled" });
        }
        if (result.status !== 200) {
          throw new CoreReadError("CORE_AUTH_UNAVAILABLE", {
            step: "staff-login",
            upstreamStatus: result.status,
            elapsedMs: result.elapsedMs,
            reason: result.status === 429 ? "rate-limited" : "http-status"
          });
        }
        const normalized = decodeCoreAuth(result.value, "AiOrchestrator", Date.now(), "staff-login", result.elapsedMs);
        return { token: normalized.token, expiresAt: normalized.expiresAt };
      }, "staff-login");
      this.#cached = credential;
      return credential;
    } catch (error) {
      if (error instanceof CoreReadError && error.code === "CORE_TIMEOUT") throw error;
      if (error instanceof CoreReadError) {
        throw new CoreReadError("CORE_AUTH_UNAVAILABLE", error.diagnostic ?? { step: "staff-login", upstreamStatus: null, reason: error.code.toLowerCase() });
      }
      throw new CoreReadError("CORE_AUTH_UNAVAILABLE", { step: "staff-login", upstreamStatus: null, reason: "network-error" });
    }
  }
}
