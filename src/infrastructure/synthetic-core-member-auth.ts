import { createHash, timingSafeEqual } from "node:crypto";
import type { VerifiedSession } from "../contracts.ts";
import type { CoreMemberAuth, CoreMemberGrant } from "../ports/core-member.ts";

type SyntheticCredentials = Readonly<{
  localToken: string;
  verifiedCardNumber: string;
  tenantCode: string;
  memberKey: string;
  tenantKey: string;
  expiresAt: number;
}>;

function tokenDigest(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

/** Single pre-verified synthetic account, provisioned by the developer before startup. */
export class SyntheticCoreMemberAuth implements CoreMemberAuth {
  readonly #token: Buffer;
  readonly #session: VerifiedSession;
  readonly #grant: CoreMemberGrant;
  readonly #lifetime = new AbortController();
  readonly #now: () => number;

  constructor(credentials: SyntheticCredentials, now = Date.now) {
    const { localToken, verifiedCardNumber, tenantCode, memberKey, tenantKey, expiresAt } = credentials;
    const remainingMs = expiresAt - now();
    if (localToken === verifiedCardNumber || !/^[A-Za-z0-9_-]{43}$/.test(localToken) ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(verifiedCardNumber) || !/^[A-Za-z0-9_-]{1,64}$/.test(tenantCode) ||
        !memberKey.trim() || !tenantKey.trim() ||
        !Number.isFinite(remainingMs) || remainingMs <= 0 || remainingMs > 15 * 60_000) {
      throw new Error("CORE_CONFIG_REJECTED");
    }
    this.#token = tokenDigest(localToken);
    this.#now = now;
    this.#session = Object.freeze({ memberKey, tenantKey, expiresAt });
    this.#grant = Object.freeze({ verifiedCardNumber, tenantCode, signal: this.#lifetime.signal });
  }

  resolveSession(localToken: string): VerifiedSession | null {
    if (!this.grantFor(this.#session) || !/^[A-Za-z0-9_-]{43}$/.test(localToken)) return null;
    return timingSafeEqual(this.#token, tokenDigest(localToken)) ? this.#session : null;
  }

  grantFor(session: VerifiedSession): CoreMemberGrant | null {
    return session === this.#session && !this.#lifetime.signal.aborted && this.#session.expiresAt > this.#now()
      ? this.#grant : null;
  }

  revokeSession(localToken: string): VerifiedSession | null {
    if (!/^[A-Za-z0-9_-]{43}$/.test(localToken) || !timingSafeEqual(this.#token, tokenDigest(localToken))) return null;
    this.#lifetime.abort();
    return this.#session;
  }
}
