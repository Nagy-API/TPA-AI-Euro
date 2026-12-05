import assert from "node:assert/strict";
import test from "node:test";
import { decodeCoreAuth } from "../src/infrastructure/core-auth-response.ts";
import { CoreMemberOtpAuth } from "../src/infrastructure/core-member-otp.ts";
import { createWindowsOtpDelivery } from "../src/infrastructure/core-operator-otp.ts";

const now = Date.UTC(2026, 11, 2);
const staffResponse = {
  accessToken: "synthetic.staff.jwt", tokenType: "Bearer", expiresAtUtc: new Date(now + 60_000).toISOString(),
  role: "AiOrchestrator", subjectId: "1", displayName: null, tenantCode: null, memberMaskedToken: null
};

test("the staff response projects only the service token and expiry", () => {
  assert.deepEqual(decodeCoreAuth(staffResponse, "AiOrchestrator", now), {
    token: "synthetic.staff.jwt", expiresAt: now + 60_000, subject: "1", tenantCode: null
  });
  const withoutOptionalDisplay = {
    accessToken: "synthetic.staff.jwt", tokenType: "Bearer", expiresAtUtc: new Date(now + 60_000).toISOString(),
    role: "AiOrchestrator", subjectId: "1", tenantCode: null
  };
  assert.deepEqual(decodeCoreAuth(withoutOptionalDisplay, "AiOrchestrator", now), {
    token: "synthetic.staff.jwt", expiresAt: now + 60_000, subject: "1", tenantCode: null
  });
});

test("malformed token metadata and wrong roles fail with a redacted error", () => {
  for (const patch of [
    { accessToken: "bad" }, { tokenType: "Basic" }, { role: "TpaAdmin" }, { role: "Member" },
    { expiresAtUtc: new Date(now).toISOString() }, { expiresAtUtc: "tomorrow" },
    { expiresAtUtc: "2027-02-30T12:30:00Z" }, { subjectId: {} },
    { subjectId: null }, { subjectId: 1 }, { displayName: [] }, { tenantCode: 42 }, { memberMaskedToken: {} }
  ]) {
    assert.throws(() => decodeCoreAuth({ ...staffResponse, ...patch }, "AiOrchestrator", now), {
      code: "CORE_AUTH_UNAVAILABLE", message: "CORE_AUTH_UNAVAILABLE"
    });
  }
});

const card = { cardNumber: "synthetic-card", mobileNumber: "01000000000", tenantCode: "synthetic-tenant", subjectId: "synthetic-subject" };
const signal = new AbortController().signal;
const otp = { oneTimeCode: "123456" };
const identify = { cardNumber: card.cardNumber, mobileNumber: card.mobileNumber };

function challengeResponse(expiresAt = Date.now() + 60_000) {
  return { cardNumber: card.cardNumber, maskedMobile: "masked", expiresAtUtc: new Date(expiresAt).toISOString(),
    message: null, devOtpPreview: "123456" };
}

function memberResponse(tenantCode: string | null = card.tenantCode) {
  return { ...staffResponse, role: "Member", subjectId: "synthetic-subject", tenantCode,
    expiresAtUtc: new Date(Date.now() + 60_000).toISOString() };
}

test("a null member tenant cannot establish a synthetic grant", async () => {
  assert.throws(() => decodeCoreAuth(memberResponse(null), "Member"), { code: "CORE_AUTH_UNAVAILABLE" });
  const strictAuth = new CoreMemberOtpAuth("http://127.0.0.1", JSON.stringify([card]), async (url) => {
    if (String(url).endsWith("/request-otp")) return Response.json(challengeResponse());
    return Response.json(memberResponse(null));
  });
  const strictChallenge = await strictAuth.identify(identify, signal);
  await assert.rejects(strictAuth.verify(strictChallenge.challengeId, otp, signal), { code: "CORE_AUTH_UNAVAILABLE" });

});

test("the optional operator channel receives the preview and the public challenge never does", async () => {
  const delivered: unknown[] = [];
  const auth = new CoreMemberOtpAuth("http://127.0.0.1", JSON.stringify([card]),
    async () => Response.json(challengeResponse()), (code, expiresAt) => delivered.push({ code, expiresAt }));
  const response = await auth.identify(identify, signal);
  assert.deepEqual(Object.keys(response), ["challengeId"]);
  assert.equal(delivered.length, 1);
  assert.equal(typeof (delivered[0] as { expiresAt: unknown }).expiresAt, "number");
});

test("an out-of-band OTP can verify when Core omits the development preview", async () => {
  const auth = new CoreMemberOtpAuth("http://127.0.0.1", JSON.stringify([card]), async (url) => {
    if (String(url).endsWith("/request-otp")) return Response.json({ ...challengeResponse(), devOtpPreview: undefined });
    return Response.json(memberResponse());
  });
  const { challengeId } = await auth.identify(identify, signal);
  const verified = await auth.verify(challengeId, otp, signal);
  assert.ok(verified);
  assert.ok(auth.resolveSession(verified.sessionToken));
});

test("malformed challenge responses cannot produce a usable challenge", async () => {
  for (const change of [{ cardNumber: "other-card" }, { expiresAtUtc: "invalid" }, { maskedMobile: 123 },
    { devOtpPreview: "invalid" }]) {
    const auth = new CoreMemberOtpAuth("http://127.0.0.1", JSON.stringify([card]),
      async () => Response.json({ ...challengeResponse(), ...change }));
    await assert.rejects(auth.identify(identify, signal), { code: "CORE_AUTH_UNAVAILABLE" });
  }
});

test("member verification fails closed for wrong role, tenant or expiry", async () => {
  for (const change of [{ role: "AiOrchestrator" }, { tenantCode: "other" }, { tenantCode: null }, { tenantCode: undefined },
    { subjectId: "other-subject" }, { tokenType: "Basic" }, { expiresAtUtc: new Date(0).toISOString() }]) {
    const auth = new CoreMemberOtpAuth("http://127.0.0.1", JSON.stringify([card]), async (url) => Response.json(
      String(url).endsWith("/request-otp") ? challengeResponse() : { ...memberResponse(), ...change }
    ));
    const challenge = await auth.identify(identify, signal);
    await assert.rejects(auth.verify(challenge.challengeId, otp, signal), { code: "CORE_AUTH_UNAVAILABLE" });
  }
});

test("challenge verification is single-flight and single-use, and local expiry is capped by member expiry", async (t) => {
  t.mock.method(Date, "now", () => now);
  const response = Promise.withResolvers<Response>();
  let verifications = 0;
  const auth = new CoreMemberOtpAuth("http://127.0.0.1", JSON.stringify([card]), async (url) => {
    if (String(url).endsWith("/request-otp")) return Response.json(challengeResponse());
    verifications++;
    return response.promise;
  });
  const { challengeId } = await auth.identify(identify, signal);
  const inFlight = auth.verify(challengeId, otp, signal);
  assert.equal(await auth.verify(challengeId, otp, signal), null);
  response.resolve(Response.json(memberResponse()));
  const verified = await inFlight;
  assert.ok(verified);
  assert.equal(verified.sessionExpiresAt, new Date(now + 60_000).toISOString());
  assert.equal(await auth.verify(challengeId, otp, signal), null);
  assert.equal(verifications, 1);
  const session = auth.resolveSession(verified.sessionToken);
  assert.ok(session);
  assert.equal(auth.grantFor(session)?.verifiedCardNumber, card.cardNumber);
  assert.equal(auth.grantFor(session)?.tenantCode, card.tenantCode);
  assert.equal(auth.grantFor({ ...session }), null);
});

test("OTP attempts and resends are bounded locally, and expired challenges never verify", async (t) => {
  let offset = 0;
  t.mock.method(Date, "now", () => now + offset);
  let verifies = 0;
  const auth = new CoreMemberOtpAuth("http://127.0.0.1", JSON.stringify([card]), async (url) => {
    if (String(url).endsWith("/request-otp")) return Response.json(challengeResponse());
    verifies++;
    return new Response(null, { status: 401 });
  });
  const first = await auth.identify(identify, signal);
  const cooldown = await auth.identify(identify, signal);
  assert.equal(await auth.verify(cooldown.challengeId, otp, signal), null);
  for (let i = 0; i < 6; i++) assert.equal(await auth.verify(first.challengeId, otp, signal), null);
  assert.equal(verifies, 5);
  offset = 30_000;
  const second = await auth.identify(identify, signal);
  assert.equal(await auth.verify(first.challengeId, otp, signal), null);
  offset += 60_000;
  assert.equal(await auth.verify(second.challengeId, otp, signal), null);
  assert.equal(verifies, 5);
});

test("session capacity rejects before consuming Core OTP and released logouts free slots", async () => {
  const accounts = Array.from({ length: 16 }, (_, index) => ({
    cardNumber: `synthetic-card-${index}`,
    mobileNumber: `010000000${String(index).padStart(2, "0")}`,
    tenantCode: "synthetic-tenant",
    subjectId: `synthetic-subject-${index}`
  }));
  let coreVerifyCalls = 0;
  let clockOffset = 0;
  const auth = new CoreMemberOtpAuth("http://127.0.0.1", JSON.stringify(accounts), async (url, init) => {
    const body = JSON.parse(String(init?.body)) as { cardNumber: string };
    if (String(url).endsWith("/request-otp")) {
      return Response.json({ ...challengeResponse(Date.now() + 300_000), cardNumber: body.cardNumber });
    }
    coreVerifyCalls++;
    const account = accounts.find((item) => item.cardNumber === body.cardNumber)!;
    return Response.json({
      ...memberResponse(account.tenantCode),
      subjectId: account.subjectId,
      expiresAtUtc: new Date(Date.now() + 900_000).toISOString()
    });
  });
  const tokens: string[] = [];
  const realNow = Date.now;
  Date.now = () => realNow() + clockOffset;
  try {
    for (let round = 0; round < 4; round++) {
      for (const account of accounts) {
        const { challengeId } = await auth.identify({ cardNumber: account.cardNumber, mobileNumber: account.mobileNumber }, signal);
        const verified = await auth.verify(challengeId, otp, signal);
        assert.ok(verified);
        tokens.push(verified.sessionToken);
      }
      clockOffset += 30_000;
    }
    assert.equal(coreVerifyCalls, 64);
    const firstAccount = accounts[0];
    const { challengeId: blockedChallenge } = await auth.identify(
      { cardNumber: firstAccount.cardNumber, mobileNumber: firstAccount.mobileNumber }, signal
    );
    await assert.rejects(auth.verify(blockedChallenge, otp, signal), { code: "CORE_AUTH_RATE_LIMITED" });
    assert.equal(coreVerifyCalls, 64);

    // Revoking frees active capacity so the unconsumed challenge can still verify, and release cleans up the record.
    assert.ok(auth.revokeSession(tokens[0]));
    const nextVerified = await auth.verify(blockedChallenge, otp, signal);
    assert.ok(nextVerified);
    assert.equal(coreVerifyCalls, 65);

    auth.releaseSession(tokens[0]);
    assert.equal(auth.revokeSession(tokens[0]), null);
  } finally {
    Date.now = realNow;
  }
});

test("OTP verification refuses an expired credential boundary instead of returning HTTP 200", async () => {
  let current = now;
  const auth = new CoreMemberOtpAuth("http://127.0.0.1", JSON.stringify([card]), async (url) => {
    if (String(url).endsWith("/request-otp")) return Response.json(challengeResponse(current + 60_000));
    const response = Response.json({
      ...memberResponse(),
      expiresAtUtc: new Date(current + 1).toISOString()
    });
    current += 1;
    return response;
  });
  const realNow = Date.now;
  Date.now = () => current;
  try {
    const { challengeId } = await auth.identify(identify, signal);
    await assert.rejects(auth.verify(challengeId, otp, signal), { code: "CORE_AUTH_UNAVAILABLE" });
  } finally {
    Date.now = realNow;
  }
});

test("CoreMemberOtpAuth validates allowlist config and operator OTP delivery rejects missing SystemRoot", (t) => {
  for (const badMembers of ["not-json", "[]", JSON.stringify([{ ...card, extra: true }]), JSON.stringify([card, card])]) {
    assert.throws(() => new CoreMemberOtpAuth("http://127.0.0.1", badMembers), /CORE_CONFIG_REJECTED/);
  }
  const prevRoot = process.env.SystemRoot;
  t.after(() => {
    if (prevRoot === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = prevRoot;
  });
  delete process.env.SystemRoot;
  assert.throws(() => createWindowsOtpDelivery(() => {}), /CORE_CONFIG_REJECTED/);
});
