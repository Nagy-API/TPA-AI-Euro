# Care+ Core gateway integration

**Status on 2026-12-02** — The existing Web application uses the updated AIS contract with mocked Core transport. Live activation remains gated on the verified staff-login response and synthetic acceptance. The work continues from [Draft PR #26](https://github.com/Nagy-API/TPA-AI-Euro/pull/26) at `2b6290bc697843575a60f0b622c9efe5f71403dc`.

## Verified OpenAPI differences

The updated sandbox OpenAPI document was retrieved directly. The table records its wire contract. The service-role restrictions, enforcement of prior OTP, member isolation and read-only behavior need authenticated runtime verification.

| Operation | Verified request and response differences |
| --- | --- |
| `POST /api/AiGateway/session` | Accepts `verifiedCardNumber` and optional `ttlMinutes`. The response schema includes `memberToken`, `expiresAtUtc` and `tenantCode`. The operation summary specifies an ephemeral `AIS-*` token. |
| `POST /api/AiGateway/session/revoke` | Accepts `memberToken`. The response includes the token, `isRevoked` and `revokedAtUtc`. |
| `GET /api/AiGateway/{memberToken}/context` | The masked DTO includes session expiry, tenant, token echo and the existing balance. Node verifies the binding and releases only `individualRemainingAmount`. |
| `GET /api/AiGateway/{memberToken}/services/coverage` | Accepts `query`, and optional `category` and `providerCode`. The result contains `isReadOnlyLookup`, the echoed query and `matchedServices`. Item fields include coverage, prior approval, co-pay, remaining balances and a nullable indicative network price in EGP. This operation takes no estimated cost. |
| `POST /api/AiGateway/{memberToken}/check-coverage` | Retains category and explicit cost. The new result contains `isReadOnlySimulation` and `estimatedCost`. The new DTO drops `grossAmount` and the internal pool fields. |
| `POST /api/Auth/staff-login` | Documents the `username` and `password` request. The successful response schema is missing. The request adapter accepts a separately supplied response decoder and checks the decoded role, token shape and expiry. The ordinary entry point has no decoder. |

OpenAPI declares a global JWT bearer scheme. Gateway operations document 401 and 403 with `ApiErrorResponseDto`, with selected 400 and 404 responses. The document does not specify operation-specific roles, the meaning of every 404, or the evidence Core checks before accepting a `verifiedCardNumber`. Node maps errors to fixed application codes and keeps upstream response content out of ordinary logs.

## Configuration and local verification

The default `mock` backend keeps the existing offline route, provider selection and [Web demo](../README.md#run-without-an-api-key-non-ai-offline-demo). Core mode uses the existing Web server with loopback requests, the existing conversation front door and a dedicated bilingual service-lookup turn. The signed WhatsApp demo stays on the offline mock. Scanner and Clinical retain their separate contracts.

Run `node --experimental-strip-types --test tests/core-gateway.test.ts` for the mocked Web journey and wire tests. The tests inject a service-auth implementation and mock every outbound Core request. Run `node --experimental-strip-types --test --test-reporter=spec 'tests/*.test.ts'` for the complete regression suite.

The following settings describe the later authorized synthetic session. Environment settings alone cannot enable today's real Core path. The ordinary bootstrap returns `CORE_AUTH_CONTRACT_REQUIRED` until a verified decoder or service-auth implementation is supplied.

| Setting | Purpose |
| --- | --- |
| `NODE_ENV=development`, `TPA_BACKEND=core`, `TPA_CORE_SYNTHETIC_DEV=true` | Select the synthetic-only Core composition. Set `ENABLE_DEMO_AUTH` to false or leave it unset. |
| `TPA_CORE_ORIGIN` | Team-approved private IPv4 or loopback origin with no URL path. Plain HTTP is confined to the authorized synthetic environment. |
| `TPA_CORE_STAFF_USERNAME`, `TPA_CORE_STAFF_PASSWORD` | Designated AiOrchestrator account through approved secret injection when a verified decoder is available. |
| `TPA_CORE_LOCAL_SESSION_TOKEN` | Separate 32-byte CSPRNG token encoded as 43 unpadded base64url characters. |
| `TPA_CORE_VERIFIED_CARD_NUMBER`, `TPA_CORE_TENANT_CODE` | Server-provisioned values for one designated synthetic member after the approved OTP flow, with `TPA_CORE_MEMBER_KEY` and `TPA_CORE_TENANT_KEY` as local aliases. |
| `TPA_CORE_EXPIRES_AT` | Local grant expiry in UTC, within 15 minutes of startup. Each AIS issuance requests five minutes and reads are fenced by both expiries. |

After authorization is enabled, send `Authorization: Bearer <local session token>` at the loopback boundary. The process binds the local token to the server-provisioned verified member. Client requests carry a message or a typed estimate and do not supply a card number, tenant, JWT or AIS token.

| Local API | Behavior |
| --- | --- |
| `POST /v1/chat` | Accepts a message and optional `ar-EG` or `en` locale. For example, send “Is MRI covered?” or “هل صورة الدم الكاملة مغطاة؟”. A valid result establishes a short topic. A supported follow-up fetches fresh facts by service code. Unresolved or multiple matches return clarification. |
| `GET /v1/member/context` | Returns the validated individual remaining amount. |
| `POST /v1/member/coverage-estimate` | Accepts an explicit finite positive cost and a verified category, for example `{"benefitCategory":"Radiology","estimatedCost":1500}`. Node supplies `providerCode: null`. The response labels the result as category-level. |
| `POST /v1/member-auth/logout` | Invalidates the local grant, cancels protected reads and asks Core to revoke any active AIS token. If remote revocation fails, the local grant stays revoked and the caller gets a safe error. A repeat logout with the original local token can retry cleanup until AIS expiry. |

Service-specific replies use Core's approved fields and deterministic wording. Private identifiers, tokens, internal pools and upstream free text stay out of inference and replies. Numeric pricing appears only when Core supplies a validated indicative network price. The estimator never derives a cost from chat.

## Remaining acceptance gates

Independent verification reported preliminary rejection of gateway requests with missing or invalid JWTs and identified exposed shared development credentials. No credential values are recorded here. Core must replace the exposed credentials before authorized acceptance. The staff-login success schema and authenticated AIS acceptance are still pending. These observations do not establish authenticated member delegation or tenant isolation.

- Obtain sanitized staff-login response metadata, including the exact JWT, role and expiry representation, and inject a tested decoder. Confirm the least-privilege AiOrchestrator account and credential storage.
- With explicitly authorized synthetic accounts and credentials, recheck missing and invalid JWT rejection, static QR rejection, issuance only after OTP, role and tenant enforcement, same-tenant cross-member denial, cross-tenant denial, expiry and revocation. Node's mocked denial tests exercise the local grant and response fences.
- Run the full synthetic Web journey for MRI and CBC in Arabic and English, an unknown or ambiguous query, a follow-up, and logout. Compare context balances before and after service lookup and category estimation. The Swagger read-only flags and mocked tests do not demonstrate absence of runtime side effects.
- Before production, require approved HTTPS and workload credentials, revocation and rotation controls, redacted proxy and APM paths, disclosure sign-off and monitored rollback. Confirm error semantics, currency for category estimates and optional provider filters with Core and Product.

## Proposed commit

`feat(core): integrate AIS sessions and service coverage chat`. Scope includes the scoped Core transport and authentication boundary, existing Web orchestration and deterministic rendering, mocked contract and regression tests, and integration documentation. Keep prior unrelated local edits, raw OpenAPI and credentials outside the commit.
