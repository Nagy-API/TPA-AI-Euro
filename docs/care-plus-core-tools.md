# Care+ Core tools expansion

Synthetic member tools checkpoint on the [Draft PR #27](https://github.com/Nagy-API/TPA-AI-Euro/pull/27) checkpoint `96f874b`.

The newer [Phase 2A acceptance record](care-plus-phase2a.md#operator-acceptance-record) and [optional capabilities guide](care-plus-optional-reads.md) record subsequent work.

## Capability matrix

| Capability | Core evidence | Care+ implementation and dependency |
| --- | --- | --- |
| Service coverage and applicable service-category sublimit | The recorded Swagger extract confirms service coverage and nullable `categorySubLimitRemainingAmount`. The synthetic Web journey was accepted by the operator. | Already implemented with session-bound choices and exact-code re-reads for selections and follow-ups. The category estimate remains a separate read-only simulation with an explicit cost. |
| Individual remaining balance | The recorded context DTO declares numeric `individualRemainingAmount` (`double`). Synthetic Core returned context HTTP 200 in the accepted journey. | The local context API already projected this field. The chat now renders a fresh balance on an explicit own-account request. Currency, policy period, and the balance's effective timestamp are pending Core confirmation. |
| Policy tier and member information | The recorded context DTO declares nullable `tierName`, `policyNumber`, `networkName` and `status`. The typed OTP response includes nullable `displayName`. | Chat now exposes only the tier display label on request. Detailed policy and member information need an approved field list and authoritative current read. OTP output is authentication metadata. |
| General benefit sublimits | The recorded context DTO declares nullable `subLimits` as an array. The extract omits the item schema. | Documented field, unimplemented chat capability. Core must confirm item fields, applicability, member visibility and meanings of null, empty and zero. |
| Provider network discovery | The SRS calls for tier-filtered search. The context's `networkName` and the service lookup's `providerCode` filter are the available contract evidence. | Directory endpoint and response unconfirmed. Core must supply an AIS-scoped directory contract and filtering semantics. |
| Claims status | The SRS and proposals describe claims and status workflows. The reviewed extracts contain no member claims status contract. | Await member-scoped endpoint, authorization rules, status vocabulary and safe response fixtures from Core. |

The evidence for this change is the sanitized schema extract from the earlier successful read-only Swagger fetch, the [Core contract review](care-plus-core-contract-review.md), and recorded synthetic behavior. The extract lists selected endpoints, so it cannot establish whether other endpoints exist. The current workspace had no approved Swagger origin or complete OpenAPI export available for a fresh read. SRS traceability came from the prior engineering audit. The standalone SRS was unavailable in this workspace.

## Confirmed contracts

| Core operation | Wire contract used or observed |
| --- | --- |
| `GET /api/AiGateway/{memberToken}/context` | Required AIS path token. Node checks HTTP 200 JSON, matching `memberToken` and `tenantCode`, and explicit UTC `sessionExpiresAtUtc` consistent with the issued AIS expiry. For balance, the selected value must be a finite nonnegative number. For tier, the selected value is a bounded display string, with null or an omitted value treated as unavailable. |
| `GET /api/AiGateway/{memberToken}/services/coverage` | Optional `query`, `category`, and `providerCode` per Swagger. The app sends the service query, verifies the AIS token and query echo and `isReadOnlyLookup`, and validates the results in nullable `matchedServices`. |
| `POST /api/AiGateway/{memberToken}/check-coverage` | Existing documented simulation and adapter. Requires a benefit category and explicit estimated cost, and validates `isReadOnlySimulation`, request echoes and typed facts including nullable `subLimitRemainingBefore`. |
| `POST /api/Auth/staff-login`, `POST /api/Auth/member/request-otp`, `POST /api/Auth/member/verify-otp`, `POST /api/AiGateway/session` | Existing authentication and AIS issuance. Runtime requires matching verified Member subject and tenant, an `AiOrchestrator` service credential and an AIS grant for the same tenant. |
| `POST /api/AiGateway/session/revoke` | Existing adapter expects a matching token echo, `isRevoked: true` and a UTC timestamp for a known active AIS token. The .NET engineer independently confirmed successful revocation and pre-expiry rejection in a separate synthetic session. |

## Chat behavior and boundaries

- Try “What is my individual remaining balance?” or «متبقي كام في رصيدي الفردي؟» for balance, and “What is my policy tier?” or «فئة وثيقتي إيه؟» for tier. Each supported turn makes a fresh context read and renders one field. While a service or selection list is active, an unqualified balance question such as “My remaining balance?” or «رصيدي المتبقي كام؟» keeps its service context. A clearly scoped individual balance or tier request starts a new topic.
- Use the existing Core port and adapter. The adapter uses only the verified session and server-bound AIS grant to build the fixed request. It validates scoped response metadata and projects the requested field. The app rechecks the session before answering. The existing local `GET /v1/member/context` continues returning only `individualRemainingAmount`.
- A missing tier returns an unavailable result. Missing or malformed balance and malformed tier fail closed. The app reports errors with fixed messages and uses no model or mock fallback. Balance output carries the numeric value without an assumed currency, period or effective timestamp.

## Local verification

| Check | Result |
| --- | --- |
| `node --experimental-strip-types --test tests/core-auth-response.test.ts tests/core-gateway.test.ts` | 64 passed, exit 0. Exercises fresh reads, field minimization, invalid and expired sessions, cross-tenant and same-tenant member isolation, malformed or absent values, upstream failure and bilingual follow-ups. |
| `npm test` | 281 passed, exit 0, up from 276 at the checkpoint. The final independent run used synthetic fixtures on loopback with `ALLOW_PAID_LLM=false`. |
| TypeScript 5.9.3 with Node 22 declarations | Strict no-emit passed on 91 files in `src`, `scripts` and `tests`. Flags were `--noEmit --strict --target ES2024 --module NodeNext --allowImportingTsExtensions --types node` and the installed Node type root. |
| `npm run docs:check` and `git diff --check` | Exit 0. |
| In-app browser, 6 December 2026 | Synthetic OTP opened the chat. A short English balance question retained the MRI choices. The short Arabic follow-up kept the selected service and its sublimit. Explicit individual balance and tier questions rendered their single fields, and logout returned to identification. |

## Questions for the .NET team

1. Can you share the versioned, approved Swagger export and redacted synthetic examples for these reads? Please flag the fields approved for verified members and confirm how wrong tenant, foreign subject, expired AIS, missing data and upstream errors are represented.
2. Which authoritative current read provides member-approved profile and policy details? What are the canonical meanings and visibility rules for profile name, policy number, status, coverage dates and network label? Is `tierName` the member-facing display value in both languages?
3. What currency, precision, balance period and snapshot time apply to `individualRemainingAmount`? What is the full item schema for `subLimits`, the canonical category key, and the meaning of null, absent, empty, zero, exhausted, and not applicable? Which buckets are member-visible and when do pending transactions affect a balance?
4. Is there an AIS-scoped provider directory? Please provide its method and path, allowed filters, tier and network eligibility rules, location precision, pagination, null/empty semantics and redacted results. Does the result express service availability at the provider?
5. Is there a verified-member claims list or status read? Please provide verb/path, ownership and tenant checks, accepted references, public status labels, last-update semantics, pagination and a redacted fixture for each outcome. How does Core make a foreign claim indistinguishable from an unknown reference?

## Live acceptance for member tools

The [live coverage browser journey and separate upstream revocation check](care-plus-core-contract-review.md#independent-upstream-acceptance-on-6-december-2026) established synthetic integration acceptance for the earlier coverage slice. Run the new member reads through the approved synthetic operator flow.

1. Obtain the approved versioned schema and the expected balance and tier for a designated synthetic account through the Core operator. Confirm release rules and balance units.
2. Verify the synthetic member through the approved Web OTP flow. Ask for individual balance and policy tier in Arabic and English. Compare each answer with a fresh authorized Core context result. Record the response status and match outcome without identifiers or values.
3. Start an MRI coverage inquiry. Verify an unqualified balance follow-up retains the active choices or the selected service, then ask explicitly for individual balance and verify the account field alone. Record synthetic outcomes and any discrepancies.

Production remains gated by authenticated TLS, Core-side Member JWT delegation and subject binding, scoped workload credentials, OTP abuse controls and redacted Core URL and search telemetry.
