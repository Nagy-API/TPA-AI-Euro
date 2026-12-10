# TPA Care+ integration contract proposals

29 November 2026 · All routes, field names, shapes, scopes and semantics below are proposals requiring Core, Channels and Security agreement. Clinical workflows also require the medical lead. Adopt the first coverage contract before expanding the tool registry. Use the repository's existing [mock API draft](api-contracts.md) as historical context and the [target architecture](care-plus-target-architecture.md) for boundaries.

## Trusted identity and transport

**Member verification → Core identity.** In the proposed Node/Core exchange, the channel captures the card number and registered-mobile input in a deterministic form, with the appropriate consent notice and version. Core resolves the registered destination and returns a uniform challenge acknowledgment. Node sends an SMS challenge only through the approved route to the independently matched registered destination. Verification consumes the challenge once, checks expiry and attempt/resend limits, and records consent through the approved identity flow before a scoped grant is issued. Agree on challenge ownership, binding to the channel/session, generic denial, audit, and recovery/step-up behavior. Role-specific staff and provider sign-in remains a separate approved identity flow.

**Channel → AI.** A proposed `POST /v1/assistant/turns` receives a service-authenticated request carrying a short-lived delegated grant. The body has `message`, `locale` (`ar-EG` or `en`), `conversationRef` and `clientTurnRef`. All are untrusted inputs. Scope comes from the trusted grant. The response contains `status`, localized `reply`, `correlationId` and optional approved UI `handoff` or `resourceRef` when the channel can safely render it. Proposed turn statuses include `ANSWERED`, `CLARIFY`, `VERIFICATION_REQUIRED`, `HANDOFF_REQUIRED`, `UNAVAILABLE` and `OUT_OF_SCOPE`.

**AI → Core.** Core validates an authenticated workload and audience-scoped delegation on each read. Agree on the issuer, token exchange or introspection, allowed audiences, lifetime and revalidation. A logical grant binds issuer, actor, role, tenant, effective subject (if applicable), verified session, purpose, operation scopes, relevant case/service relationship, consent reference/version and expiry. Subject selection for a dependent requires verified parental/guardian or delegated entitlement under Core policy. A switch reissues the grant, invalidates previous turn context and fences in-flight results. Session or tool body fields cannot override grants. Credential material stays out of model inputs and telemetry. Where a reference is present in a path, Core independently checks its tenant, active subject and purpose before data access.

**Shared conventions.** Use strict versioned JSON on a private authenticated transport. Each request gets a trusted opaque `X-Correlation-Id`, and optionally a W3C `traceparent` for internal tracing across services. Correlation identifies a request, with separate opaque job/operation IDs for idempotency. Agree on ID generation, allowed propagation, UTC instants, error schema, API versioning, maximum sizes, paging and service/benefit taxonomy. Deadline and cancellation propagate across calls. Retrying safe reads is bounded by time and failure type. Retry classification is application-controlled. Operations receive separate authorization and use separate least-privilege credentials by workload; a broad AI service role grants no member read by itself.

## Proposed `.NET` reads for the AI service

The following paths are relative to `/internal/v1`. AI can propose a supported service, search filter or status topic. Trusted code chooses the endpoint, applies scope and resolves references. All `/me` routes use the active verified subject. Member chat receives a channel-appropriate subset. Staff and providers use separate role- and case-scoped routes owned by Core.

| Operation and example scope | Request allowlist | Proposed response and boundary |
| --- | --- | --- |
| `GET /me/profile` · `member.profile.read` | No filter | `displayName` only when approved for the channel, `tierLabel`, `locale`, `policyPeriod`, `asOf`. Consent, card number, contact details or dependent lists belong in their approved identity/UI flows. |
| `GET /me/eligibility` · `member.eligibility.read` | Optional validated canonical service code | `eligibilityStatus`, effective interval, `tierLabel`, `networkEligibility` if service/provider context supports it, backend-supplied co-pay or alert fields only for this scope, `reasonCode`, `asOf`. Current status comes from Core. |
| `GET /me/coverage?serviceCode=...` · `member.coverage.read` | One canonical service code chosen against a bounded catalog. Provider/tariff and quote inputs can be added only through a separately agreed contract. | Typed outcome, policy version, conditional requirements, benefit context and meaningful nullable facts. Initial scoped read. |
| `GET /me/balances` · `member.balances.read` | Optional approved benefit category | `asOf`, `policyPeriod`, `individualAnnual` and eligible `benefitBalances[]` with limit, used and remaining as Core defines them, currency and partial-data flags. Corporate pools and other members' values remain protected. |
| `GET /me/network/providers` · `member.network.read` | Canonical `providerType`, coarse area or approved user-shared coordinates, bounded `limit`, opaque `cursor` | Tenant/tier/exception-filtered entries with name, area, type, allowed contact, optional map point and Core-derived distance. Tariffs remain in authorized staff data. Node receives explicit location consent before releasing any precise position. |
| `GET /me/statement` · `member.statement.read` | Bounded date range, page size and opaque cursor bound to scope/filter/snapshot | `asOf`, `snapshotRef`, entries with effective timestamp, provider/service, `benefitBucket`, transaction type/status, gross, insurer paid, member co-pay and running balance, plus `nextCursor`. Core defines posting order, pending vs posted entries and reversals. Chat may offer a secure route to the statement. |
| `GET /me/authorizations/{authorizationRef}` · `member.authorizations.read` | Trusted opaque ref selected from a Core-authorized listing or resolved from explicit user input through scoped Core lookup | `decisionStatus`, `signedAt`, authorized status explanation, member-visible conditions and next action. Include a signed approval code only if Core marks it releasable for that role and channel. The Core record remains authoritative. An unavailable or unknown ref has a uniform external response. |

Core should define whether an independent member authorization-status listing is needed, and implement it with the same scoped pagination and omission rules. Corporate statement, insurer reporting, provider claim status and clinician case reads use separate Core contracts and roles and stay outside the member assistant registry.

### First read example

```json
{
  "schemaVersion": "1.0",
  "correlationId": "req-demo-001",
  "source": "POLICY_ENGINE",
  "asOf": "2026-11-29T09:00:00Z",
  "policyVersion": "demo-v7",
  "serviceCode": "MRI",
  "coverageStatus": "COVERED_WITH_CONDITIONS",
  "coPayBasisPoints": 2000,
  "remainingBenefit": { "minorUnits": 500000, "currency": "EGP" },
  "balanceBucket": "IMAGING",
  "requiresPreauthorization": true,
  "conditionCodes": ["PREAUTH_REQUIRED"]
}
```

This example uses fictional facts. Amounts are integer minor units with ISO currency, and 2,000 basis points display as 20%. Define allowable signed amounts per ledger operation and Core rounding rules. Proposed statuses are `COVERED`, `COVERED_WITH_CONDITIONS`, `EXCLUDED` and `UNKNOWN`. `UNKNOWN`, an unsupported service, stale/backdated facts and an excluded service have distinct outcomes. `null` is unknown or inapplicable per field contract, while zero is an explicit returned value. Unknown required conditions or invalid domain invariants prevent an answer using partial financial facts. Render mandatory qualifiers and `asOf` even in a co-pay or remaining-limit follow-up. The remaining benefit is a snapshot of a category balance under Core rules. A price, payable, reservation, approval and entitlement live under separate explicit semantics. Core and Product must settle precedence of exclusions/riders, limits/pool interaction, 80% warning and exhaustion/Ex-Gratia behaviors, reserve/post/reverse, stale snapshots, and effective date/time conventions before exposure.

## AI job contracts for Core and the workbench

Proposed asynchronous AI-side routes use private service authentication. Core creates and owns the business request, stores case records and attachment versions, and keeps the approved drafts and human decisions. AI may create scoped processing jobs for its own capabilities. POST returns `202` with `jobRef`, `status` and `correlationId`. On an ambiguous submission or documented transient failure, the authorized client can retry within budget using the original key and request fingerprint. The same authorized payload resolves to the original job. Each key is scoped to operation, tenant and case, and a changed fingerprint returns a conflict. Agree on the key validity window.

Core polls `GET /internal/v1/jobs/{jobRef}` with a current `case.jobs.read` grant scoped to the same tenant, case and job. Each poll revalidates the workload and current case access before returning `200` with `jobRef`, `status` and `correlationId`. Status includes `QUEUED`, `PROCESSING`, `SUCCEEDED`, `NEEDS_REVIEW`, `FAILED` and `SUPERSEDED`. Validated `output` is included on `SUCCEEDED` or `NEEDS_REVIEW` only while the snapshot and disclosure permission remain current. `FAILED` and `SUPERSEDED` may return a documented safe reason. A worker obtains a separate short-lived, case/job-scoped execution grant at dequeue after reauthorization. It can renew only while the case and input version remain eligible. The queue carries opaque job and case references without submitter bearer credentials. A future callback needs separate authentication, replay and idempotency agreement.

| Contract and proposed scope | Request | Output |
| --- | --- | --- |
| `POST /internal/v1/document-extractions` · `case.documents.extract` | `caseRef`, `caseVersion`, `attachmentRef`, `attachmentVersion` or digest, `documentType` (`PRESCRIPTION` or `MEDICAL_REPORT`), optional `localeHint`, `schemaVersion` and idempotency key. Case authorization and restricted file access derive from the over-the-wire grant and trusted storage broker. | `jobRef`, source/version and processor versions, `fields[]` containing `field`, `state` (`PRESENT`, `UNCERTAIN`, `ABSENT`), `value` when supported, optional confidence, and evidence refs. Return `warnings`, per-page unreadable markers and review status. Allowlisted fields include document date, source-observed requested service, diagnosis as written, and medication name/strength/unit/quantity when explicitly present. |
| `POST /internal/v1/clinical-summaries` · `case.summary.draft` | `caseRef`, `caseVersion`, approved `snapshotRef`, optional accepted `extractionRefs`, `locale`, `schemaVersion` and idempotency key. Snapshot contains only permitted case evidence and separately identified Core fact references and timestamps. | `jobRef`, versioned sections such as `DOCUMENTED_CONCERN`, `REQUESTED_SERVICE`, `RELEVANT_HISTORY`, `MISSING_OR_CONFLICTING_EVIDENCE`, `evidenceRefs[]`, `uncertainties`, and `humanReviewRequired: true`. Separate optional `coreFactRefs` retain Core provenance for display. Approval status, clinical recommendations and amounts come from their authoritative sources outside this draft. |

An evidence ref identifies immutable `attachmentRef`, version, page and a bounded source region or span, or a trusted snapshot entity/version. The workbench displays the cited source and original attachment to authorized reviewers. Missing or illegible critical fields remain unresolved. Inferred field values, instructions embedded in attachments and model-supplied access links are rejected. File bytes and access tokens go through the approved storage path. An extraction cannot create an authorization request or update medical records. On revision or revocation, mark stale jobs superseded and omit draft release until an authorized current snapshot is available. Workbench records reviewer identity, corrections and signed Core decisions separately.

## Error semantics and safe client behavior

Propose JSON `{ "code": "CORE_UNAVAILABLE", "correlationId": "req-demo-001", "retryable": true }` as a cross-service envelope. Include only a documented safe message key if needed. Channel output maps to localized approved text. Internal details and provider exceptions stay in restricted diagnostics.

| HTTP and code | Meaning and caller action |
| --- | --- |
| `400 INVALID_REQUEST` · `422 UNSUPPORTED_SERVICE` / `UNSUPPORTED_DOCUMENT` | Schema or taxonomy rejection. Clarify or refer safely. An unsupported request is distinct from a Core exclusion. |
| `401 VERIFICATION_REQUIRED` | Missing, expired or invalid delegated context. Invalidate local context, prompt via trusted channel verification, then require a new turn. |
| `403 ACCESS_DENIED` · `404 RESOURCE_UNAVAILABLE` | Deny the operation with no data release. Use a uniform outer response for unknown vs inaccessible protected objects when existence is sensitive. Audit the internal category. |
| `409 VERSION_CONFLICT` / `IDEMPOTENCY_CONFLICT` | Stale authorized snapshot or changed payload under a reused key. Core refreshes snapshot or issues a new job. Keep any superseded draft out of the active case view. |
| `429 RATE_LIMITED` | Back off with bounded, policy-approved `Retry-After`; avoid disclosing identity-dependent thresholds. No unconstrained retries. |
| `502 INVALID_UPSTREAM_RESPONSE` · `503 CORE_UNAVAILABLE` · `504 DEADLINE_EXCEEDED` | Fail closed, cancel outstanding work and use localized safe fallback. Retry policy must respect idempotency, lifetime and total budget. |

An authorized `UNKNOWN` coverage result is a successful read with explicit domain uncertainty. It does not become an approval or an exclusion. Confirm with the team whether terminal OCR/clinical failures should use job status plus typed reason rather than repeated transport errors.

**Agreement required.** Core and Security sign the issuer/audience/auth matrix, trusted identity lifecycle and case grants. Core and Product sign canonical service codes, financial/status definitions and release taxonomy. Node and Security sign channel fallback, secure-link behavior and allowed content by data class. The medical lead signs allowable extracted fields and summary review rubric. AI, Core and Node sign wire examples, versioning, deadlines and synthetic contract fixtures.
