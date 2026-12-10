# Changelog

## 2026-11-22 — Bootstrap documentation (local only)

- Initial architecture, secure identity gate, API contract draft, handoff, roadmap and source notes.
- Mermaid diagrams for system, member verification, coverage inquiry and states/use cases.
- Draft synthetic fixture and evaluation scenarios.
- First-vertical-slice task breakdown, zero-dependency docs/fixture checker, and GitHub Actions docs workflow.
- Local validator executed successfully (not an application test).
- No application code, tests, backend integration or GitHub remote creation claimed.

> Append an entry for each meaningful merged change including files/feature, evidence, risks and relevant issue/PR if known.

## 2026-11-23 — First runnable coverage inquiry slice (feature PR, not production)

- Added Node.js TypeScript server, demo-only fixed-scope sessions, synthetic tier coverage fixtures, Claude tool-use intent selector and deterministic safe formatter.
- Added offline keyword selector expressly marked NON-AI to demonstrate flow without credentials.
- Added executable unit/HTTP tests; local evidence `npm test`: 16/16 passed; strict typecheck and docs validator passed; live curl local smoke passed.
- Pending: real Anthropic model call, domain API agreement, OTP authentication, production security review, human escalation and deployment.


## 2026-11-23 — Intent evaluation harness (PR #1 follow-up)

- Added 14 synthetic Arabic/English intent cases with exact expected tool selection and critical-case markers.
- Added zero-dependency evaluation runner (`npm run eval:cases`, `npm run eval:live`) and offline evaluation unit tests.
- Observed GitHub Actions Jobs report `runner_id=0`, `steps=[]`, and failure within seconds; suspect scheduling/account runner issue, but root cause remains unverified without GitHub UI annotation/logs. No workflow YAML changed.
- Live Anthropic API not called (no key in local environment).

## 2026-11-23 — Free-first development / no external API costs

- Decided to defer all paid LLM and hosted integrations until Nagy explicitly authorizes budget.
- Introduced runtime coverage boundary validation and offline-by-default selector factory with double opt-in for paid provider mode.
- Added regression tests for invalid backend coverage, bad numeric values, mismatch of service or provenance, and accidental paid mode.
- Local validation evidence: 32/32 tests, strict local TypeScript check, docs sanity checker, health 200 / GOLD MRI 200 / unauthenticated 401 smoke.
- Draft PR #1 remains unmerged. CI failure before GitHub runner steps unresolved; do not mark green.

## 2026-11-23 — Parallel agent milestone / integration planning

- Verified remote Draft PR #4 (offline QA, 5 tests added) and Draft PR #5 (fictional member verification flow, 16 tests added), both pending integration and review into baseline feature PR #1.
- Recorded GitHub Actions check annotation indicating payment failure or spending-limit restriction before runner allocation; no hosted green CI and no charges approved.
- Established next Integration task in Issue #6 and permanent Nagy workflow rules: new Codex chat per completed task, one primary local project folder and one Git writer at a time, explicit model/effort choice per prompt, continued zero-paid-API work.

## 2026-11-23 — Offline member journey integration draft

- Combined PR #4's contract tests and CI diagnosis with PR #5's mock member verification on top of the latest coverage base. The README now walks through identification, mock OTP, scoped chat and logout. Fixed tokens are an explicit legacy option.
- Verified locally on Node 24.14.1 with `npm test` (53/53), `python scripts/validate_repository.py`, and strict TypeScript 5.9.3. Loopback HTTP confirmed fixture-specific MRI responses, failed OTP, scoped access, logout, expiry with an injected clock, and generic backend 503s. See [Project Status](../PROJECT_STATUS.md#integration-verification--2026-11-23).
- Hosted Actions runner allocation remains blocked by GitHub's payment/spending-limit restriction. Live TPA and LLM integrations and real OTP remain unverified. The integration candidate is for review under [Issue #6](https://github.com/Nagy-API/TPA-AI-Euro/issues/6).

## 2026-11-23 — GitHub Actions started and passed after public visibility change

- Nagy switched `Nagy-API/TPA-AI-Euro` from private to public. Verified visibility on GitHub. Avoid committing sensitive material.
- Re-ran the two previously blocked workflows at integration commit `d29fd184d968b72a7bf03485968555a626e48092`: Node offline tests [run 45137965791](https://github.com/Nagy-API/TPA-AI-Euro/actions/runs/45137965791) attempt 2 **success**; docs validator [run 45137965890](https://github.com/Nagy-API/TPA-AI-Euro/actions/runs/45137965890) attempt 2 **success**. Previous billing/spending-limit startup error no longer reproduced.
- Draft PR #7 remains pending review; main and production remain unchanged.

## 2026-11-23 — Nagy-approved first offline demo merged into main

- Reviewed complete synthetic member verification/coverage flow, tool scoping, validation, tests and documentation; checked current tracked tree for common committed secret formats (limited pattern scan; not a full historic secret audit).
- Merged [PR #7](https://github.com/Nagy-API/TPA-AI-Euro/pull/7) into `feat/coverage-inquiry-v1`, merge SHA `6a0a65dae3ea5115df9c2facb68060caeb3cfe23`.
- GitHub-hosted tests and docs validation both passed on the updated feature tip.
- Squash-merged [PR #1](https://github.com/Nagy-API/TPA-AI-Euro/pull/1) into `main`, SHA `aec8b58f2ef9cea806b10157a34d067a5370b3b6`. Both GitHub workflows passed on this main commit.
- Closed redundant source PR #4 and PR #5 with explanatory comments; their changes are already in the merged integration. No branch deleted; no deployment or paid API use.
- Updated source-of-truth status, handoff and roadmap. Only fictional mock data and offline selector work; production integration and true LLM behavior remain unverified.

## 2026-11-23 — V0.2 offline coverage follow-ups

- Added a two-minute, session-scoped topic for [Issue #8](https://github.com/Nagy-API/TPA-AI-Euro/issues/8). One synthetic service code and expiry let a verified member ask a narrow co-pay follow-up. Each lookup reads fresh mock coverage and validates the response.
- Clarification clears an ambiguous or unrelated topic. Session expiry, rotation, revocation and logout invalidate it. Existing chat and auth payloads and legacy single-turn behavior are compatible. The offline rules are **NOT a real LLM**.
- Local verification on Node 24.14.1 passed all 60 tests, docs validation and strict TypeScript 5.9.3 checking. The offline evaluation preview listed 14 synthetic cases.
- Opened [Draft PR #10](https://github.com/Nagy-API/TPA-AI-Euro/pull/10) against `main` with implementation commit `cca12953a61dd9a237b00855683cc75102b2d66f`.

## 2026-11-23 — V0.2 approved, merged, and paused

- Nagy authorized review and merge of [PR #10](https://github.com/Nagy-API/TPA-AI-Euro/pull/10) for offline conversation context. Reviewed scope/negative tests, merged into `main` at `a5edbec7d908f3bfd9e3e88a9415e2241e076649`.
- PR #10 checks passed on head `058ee88bc9f550c128e98aaf3a1c6e8be66d0a37`; 60/60 tests were agent-reported locally. Main checks must be verified per subsequent commit.
- Explicit project decision: **pause speculative AI feature work**. Backend/TPA contract [Issue #9](https://github.com/Nagy-API/TPA-AI-Euro/issues/9) remains deferred; paid LLM, live data and channels remain out of scope until approved.
- Updated status, handoff, roadmap and README to support future chat/agent continuity. No production release, secrets, healthcare data or paid API calls.

## 2026-11-23 — Local Web Chat for the synthetic demo

- Added the Arabic RTL browser journey and three public fictional accounts for [Issue #11](https://github.com/Nagy-API/TPA-AI-Euro/issues/11). The page reuses the existing verification, chat and logout APIs and is available in verified offline mode at `/demo` on loopback.
- Added HTTP tests for the page, assets, security headers and access gates. On Node 24.14.1, `npm test` passed **63/63**, `npm run docs:check` passed, `npm run eval:cases` listed **14** fixtures, and strict TypeScript 5.9.3 passed.
- Chrome verified Gold, Silver and VIP MRI and co-pay follow-ups, responsive desktop/tablet/mobile layouts, invalid OTP recovery, logout, reload reset, and automatic expiry and retry after an injected synthetic 503. See [Project Status](../PROJECT_STATUS.md#local-web-chat-demo).

## 2026-11-24 — Local Ollama intent selection for review

- Added opt-in Ollama intent selection for [Issue #13](https://github.com/Nagy-API/TPA-AI-Euro/issues/13), with a fixed loopback endpoint, local-model check, eligibility screening, exact tool validation and observable failures. The same Web Chat and mock coverage flow support both fixture and Ollama modes.
- Added simulated provider tests, verified scoping integration tests and an opt-in comparison across 21 synthetic cases. Local tests passed 77/77 with docs and typecheck. The real model matched 19/21 and the verified browser/HTTP flow passed. See [Project Status](../PROJECT_STATUS.md#v03-local-ollama-review) for timings and the two mismatches.

## 2026-11-24 — PR #16 architectural review follow-up

- Added application-side third-party refusal with topic clearing, more precise credential screening, and a bounded chat deadline that cancels Ollama on timeout, disconnect, or imminent session expiry. Existing exact co-pay follow-ups resolve in the authenticated session without inference.
- Re-ran the 29 supplied Issue #15 scenarios and a separate 16-case frozen holdout through verified HTTP. Recorded outcomes, proposal and lookup counts, latency and open issues in [Project Status](../PROJECT_STATUS.md#pr-16-architectural-review-follow-up).

## 2026-11-24 — Ground service selection before coverage

- Added a fail-closed service evidence check before policy lookups and topic storage. The check applies to model proposals for all three catalog services and handles common Egyptian Arabic paraphrases, conflicting evidence, and recognized third-party requests.
- The exposed dental-to-CBC case now clarifies despite the model's invalid service proposal. The fresh verified HTTP holdout recorded 11/12 correct required lookups and zero wrong-service or unauthorized lookups. See [Project Status](../PROJECT_STATUS.md#pr-16-service-grounding-review).

## 2026-11-24 — Ollama V0.3 approved and merged into main

- Nagy approved the bounded, synthetic, local-only model integration after architecture review. [PR #16](https://github.com/Nagy-API/TPA-AI-Euro/pull/16) squash-merged into `main`, SHA `b44596071798aeee1fac6e1162022754e8185c81`. No deployment, branch deletion or paid API calls.
- GitHub-hosted Node tests and docs validator passed on the resulting merge commit. Known limitation: first fresh 24-case grounding holdout yielded 11/12 required coverage lookups and 0 wrong/unauthorized lookups in those cases; the system clarified a valid CBC paraphrase.
- Updated root status/hand-off docs for merged local Ollama experiment and local-only browser trial. Real identity, policy APIs, WhatsApp, production hardening and broader model accuracy remain out of scope.

## 2026-11-24 — V0.4 grounded conversation draft

- Added explicit conversational intents and approved Egyptian Arabic replies for verified local Ollama chat. A scoped topic supports fresh copay, limit and preapproval lookups. The fixture selector stays the default.
- Distinguished unsupported procedures, missing fixture data and confirmed policy exclusions. Protected lookups require corroborated service evidence, and the server renders benefits from the validated policy result.
- Reproduced the reported Gold conversation in the existing Web Demo. Recorded test, model, tool and latency evidence, including the safe rehabilitation miss, in [Project Status](../PROJECT_STATUS.md#v04-grounded-conversation--issue-17).

## 2026-11-24 — V0.4 recall revision after independent QA

- Resolve positively identified catalog requests without requiring a second model vote. Retain corroboration for descriptive services and non-explicit follow-ups, and keep competing, unsupported and out-of-scope requests away from policy lookups.
- Keep a scoped, time-bounded pending benefit when asking which procedure the user meant. A later choice can complete that request. An active topic and pending clarification cannot coexist.
- Added exposed multi-turn HTTP regressions and tests for personalized versus general benefits, clarification, and non-lookup replies. The replay recovered 35/38 required lookups with zero wrong, unexpected or unauthorized lookups. Fresh independent QA remains pending.

## 2026-11-24 — Typed resolution after the second V0.4 acceptance review

- Split semantic proposals and conditional grounding from deterministic turn resolution. Store one expiring active service or pending clarification per verified session.
- Added tests for service correction, pending expiry, general price questions and recovery from a mistaken first-pass route.
- Preserved the second independent suite as an exposed HTTP replay. See the [baseline diagnosis](v04-qa2-diagnostics.md) and [candidate evidence](../PROJECT_STATUS.md#typed-turn-resolution-after-qa2).

## 2026-11-25 — Grounded response usefulness

- Retained a non-lookup referral after missing fixture data or an unsupported procedure. Added bounded replies for coverage escalation, exclusion questions and unauthorized approval or policy actions.
- Distinguished definitions from personal questions that need a service, kept the active topic when explaining a displayed balance, and corroborated contextual coverage questions before looking up the verified topic.
- Documented the ten incomplete reviewed QA2 scenarios and the disclosed replays in the [diagnostic report](v04-qa2-diagnostics.md).

## 2026-11-25 — Verified Web Chat manual acceptance fixes

- Accept a complete, unambiguous service selection in the verified chat. Resolve CBC shorthand while clarification is pending or while CBC is active. Return distinct replies for policy tier, name and nearest branch questions.
- Require corroborating benefit evidence for contextual coverage and retain the conditional status returned by the policy fixture.
- Added deterministic resolver cases, verified HTTP replay and transport cancellation and session revocation regressions. Recorded the baseline trace and local browser evidence in the [diagnostic report](v04-qa2-diagnostics.md#nagy-manual-web-chat).

## 2026-11-28 — V0.4 acceptance follow-up

- Route explicit provider logistics and approval execution requests to replies before inference or policy lookup. A service mention in a broader message also needs coverage evidence or a pending service clarification.
- Keep an active service and its original expiry when grounded benefit categories conflict. Ask which benefit the member meant with no additional lookup. Preserve the service when explaining the difference between a displayed limit and an amount due.
- Accept corroborated preapproval and CBC descriptions, and preserve the referral when the member asks whom to contact. Added resolver and verified HTTP coverage for these cases.

## 2026-11-28 — V0.5 bounded conversational experiment

- Added `hub` and `ollama-v05` for the verified localhost demo. Both transports use structured interpretation and approved reply composition through the same inference port.
- Bound conversation summaries to the verified session and corroborate the proposed read against the current turn. Preserve fresh synthetic policy values, conditions and currency by rendering approved clauses in TPA.
- Added contextual public FAQ examples, human contact guidance, provider timeout handling and regression tests for unsafe proposals, fabricated benefits, session isolation and cancellation. See the [V0.5 verification record](../PROJECT_STATUS.md#v05-bounded-conversational-experiment).

## 2026-11-28 — Synthetic WhatsApp Cloud API candidate

- Added a dedicated opt-in loopback callback with Meta challenge verification and raw-body signatures. It limits incoming events to the configured test WABA, phone number ID and senders, then deduplicates and queues them per sender.
- Reused the synthetic member verification, authorized coverage and V0.5 conversation services. The channel keeps challenges and sessions on the server and sends replies through the official Meta Graph endpoint.
- Added 14 WhatsApp tests using signed fixtures and stubbed model and Graph transports within the 152-test local suite. Documented Meta test number setup, restricted HTTPS tunneling and mobile acceptance. Live Meta delivery remains pending approval. See the [verification record](../PROJECT_STATUS.md#synthetic-whatsapp-test-adapter).

## 2026-11-28 — V0.6 synthetic OpenAI Responses evaluation candidate

- Added strict Responses parsing, local schema and reply-plan validation, request deadlines, token and estimated spend reservations, and a synthetic-only activation gate. Commercial mode is disabled by default.
- Preserved mandatory prior approval in focused replies. Customer-service guidance directs members to contact details in their policy or insurance card when those details are available.
- Added an offline transport replay for 22 fictional turns, scoped lookup checks and per-turn composition outcomes. See the [verification record](../PROJECT_STATUS.md#v06-synthetic-conversation-evaluation).

## 2026-11-29 — Care+ Smart Document Scanner (isolated local branch)

- Added a synthetic one-page PNG scanner CLI with bounded validation, installed GLM-OCR transcription, schema-validated field evidence, and mandatory human review.
- Froze eight fictional scans and their expected results. Actual OCR matched 49/57 field states and values, with 1 unsupported value and 6 omissions. The [scanner runbook](document-scanner.md) separates OCR measurements from the authored-transcript stub.

## 2026-11-29 — Care+ Clinical Pre-Screening V0.1 (local synthetic slice)

- Added an evidence-verification workflow and provisional CaseSnapshot feeding evidence-linked drafts with explicit conflicts, missing fields and clinician review.
- Added Arabic, English and quarantined-document CLI scenarios and fixture and local Ollama provider modes. See the [clinical runbook](clinical-prescreening.md).

## 2026-11-30 — Care+ Integrated Demo

- Combined the verified conversation and WhatsApp stack with the scanner and clinical checkpoints on a local integration branch. The combined script list exposes each original entry point.
- Added the [unified offline runbook](care-plus-integrated-demo.md) for verified Web chat, signed WhatsApp fixtures, scanner replay and evidence-backed clinical draft review.

## 2026-11-30 — Care+ layered conversation inference

- Published the integrated baseline as [Draft PR #25](https://github.com/Nagy-API/TPA-AI-Euro/pull/25). Hosted offline tests and docs checks passed.
- Separated the conversational inference port from Hub and shared HTTP transport code. Composed the existing local providers at Web and WhatsApp startup and covered provider substitution, closed startup and safe turn failures. [Composition decision](decisions/0007-conversation-inference-composition.md)
- Independently re-ran the baseline and layered checkpoint offline and confirmed the provider boundary and synthetic scope. Recorded the Core contract and cancellation approval gates.

## 2026-11-29 — TPA Care+ SRS alignment review draft

- Reviewed the SRS, simulated journeys, current repository, Draft PR stack and hosted checks. Recorded [current-state evidence and traceability](care-plus-srs-audit.md).
- Drafted the [AI architecture](care-plus-target-architecture.md), [Core, channel and clinical integration contracts](care-plus-api-proposals.md) and [evaluation, ownership, roadmap and agent handoffs](care-plus-execution-plan.md). Implementation and stakeholder decisions are pending review.

## 2026-11-29 — V0.6 benefit follow-up correction candidate

- Resolve bounded Arabic and English questions about co-pay, remaining limit and prior approval from the active verified service. Reuse fresh backend facts and preserve the existing approval wording without provider calls for these turns.
- Reproduce the disclosed grounding abstention offline and test negation, alternate procedures, expiry, authorization and unsupported purposes. Keep the published PR in Draft while the local candidate is reviewed.

## 2026-11-30 — Care+ consolidation checkpoints

- Published the verified benefit follow-up fix `2b8fb71` to [Draft #22](https://github.com/Nagy-API/TPA-AI-Euro/pull/22). The offline suite passed 183/183 and both disclosed bilingual wire stubs preserved all labeled facts and scoped reads.
- Published the existing Clinical Pre-Screening V0.1 commit `a670c80` as [Draft #24](https://github.com/Nagy-API/TPA-AI-Euro/pull/24) on the scanner branch. The 114-test offline suite, scanner fixture replay and three synthetic clinical CLI cases passed.
- Recorded both stacks, hosted checks and observed conflicts in [Project Status](../PROJECT_STATUS.md#care-consolidation-checkpoint). The [handoff](../HANDOFF.md#proposed-synthetic-demo-integration) specifies an offline demo sequence and its outstanding acceptance gates.

## 2026-12-02 — Care+ Core gateway synthetic development integration

- Added context and category estimates through the Core backend adapter and Web composition. Core mode requires an independently bound synthetic grant.
- Added response validation and member-field projection, deadlines and cancellation, post-read grant checks, redacted diagnostics and deterministic financial text. See the [Core runbook and remaining gates](care-plus-core-contract-review.md).

## 2026-12-02 — Updated AIS sessions and service-specific coverage

- Updated the Core transport for ephemeral session issuance and revocation, revised context and estimate DTOs and a separate service-coverage lookup.
- Connected Arabic and English service queries and session-scoped follow-ups to the existing Web assistant. Added the injectable staff-authentication boundary and kept live activation gated on the verified staff-login response.

## 2026-12-02 — Core staff authentication and member OTP

- Wired the Core staff response decoder and the real member OTP request and verify paths into synthetic Web startup. Bound each local grant to a provisioned card, subject and tenant before AIS issuance.
- Preserved redacted responses, expiry, AIS revocation and the offline default. Documented secure local injection and the independent verifier's acceptance window.
- Added a direct DPAPI subject handoff for Member A, tenant checks before protected reads, and focused regression coverage for AIS cleanup, bilingual service queries and category balance invariance.
- Added safe redacted Core diagnostic reporting (`operation`, `step`, `code`, `upstreamStatus`, `elapsedMs`, `reason`) across `/v1/chat` and all Core gateway/auth boundaries, tolerated omitted optional auth display fields, sub-second context expiry rounding and case-normalized lookup echoes, gated null member tenant acceptance behind explicit `TPA_CORE_ALLOW_NULL_MEMBER_TENANT=true`, freed released logouts before active session capacity checks, and hardened `scripts/start-core-synthetic.ps1` and `scripts/validate_repository.py`.

## 2026-12-03 — Synthetic Core context expiry compatibility

- Replayed the live seven-digit context expiry without a timezone. The synthetic Web adapter validates it as UTC and requires equality with the issued AIS expiry at millisecond precision. Production validation requires explicit UTC.
- Added regressions for verified context and chat, explicit UTC, invalid dates and types, expiry mismatch, session expiry, and production rejection. The [Core runbook](care-plus-core-contract-review.md#core-context-expiry-serialization-defect) records the serialization defect and the upstream correction.

## 2026-12-05 — Core service coverage resolution on Draft PR #27

- Verified live that Core returns multiple distinct rows for common MRI and CBC queries and returns those broader lists even when an explicit code identifies one row.
- Resolved a unique exact code in the gateway before applying the existing coverage validation. Added regressions for the exact-code follow-up, duplicate codes and malformed selected coverage.
- Live synthetic replay confirmed bilingual exact-code coverage, follow-ups, unknown service clarification and logout. [Sanitized evidence](care-plus-core-contract-review.md#live-service-coverage-resolution)

## 2026-12-05 — Bilingual Core catalog choices

- Projected authoritative service names and codes for multiple catalog matches. Added numbered Web buttons and typed selections backed by a short-lived, verified-session list. Selection and follow-ups re-read coverage by exact code.
- Distinguished empty catalog searches from multiple matches. Verified the live Chrome workflow in both languages, including selection, follow-ups and logout.
- Removed the timezone-free context and null member tenant fallbacks after the authorized sandbox passed with strict validation.

## 2026-12-05 — Core coverage checkpoint review

- Recovered the uncommitted Core diff on Draft PR #27. Fixed typed selection of displayed catalog labels and codes, enforced the earlier validated context expiry, and improved the Web handling of long lists and rejected private input.
- Verified the complete offline suite, focused Cairo-time Core and conversation tests, strict TypeScript, and fixture browser acceptance at mobile, tablet and desktop widths. Confirmed typed auth responses from live Swagger. Fresh authenticated LAN acceptance is pending for the local operator. [Manual live acceptance](care-plus-core-contract-review.md#manual-live-acceptance)

## 2026-12-05 — Operator Core coverage acceptance

- Recorded the operator's live OTP, MRI and CBC choices and coverage, context switch, Core HTTP 200 reads and browser logout on `96f874b`. Independent upstream revocation evidence was recorded on 6 December. Seven focused logout and gateway tests passed with mocked Core.
- Deferred broad catalog matches, full-summary benefit follow-ups and Swagger unavailability during the operator run. [Acceptance record and Core evidence requirements](care-plus-core-contract-review.md#operator-acceptance-on-5-december-2026)

## 2026-12-05 — Core member balance and policy tier

- Added bilingual chat answers for individual remaining balance and policy tier via fresh reads of the existing AIS context. Preserved service-bound limit follow-ups and validated only the field requested by each member query.
- Recorded supported contracts and the outstanding Core dependencies for detailed member and policy data, general sublimits, provider network and claims status. [Expansion report](care-plus-core-tools.md)

## 2026-12-06 — Synthetic Core integration acceptance

- Combined the accepted operator Web coverage journey with an independent upstream AIS revoke and pre-expiry replay check. The upstream check used a separate synthetic session. Live acceptance of the new member tools and production gates remain open. [Acceptance record](care-plus-core-contract-review.md#independent-upstream-acceptance-on-6-december-2026)

## 2026-12-07 — Care+ Phase 2A member and policy intelligence

- Added scoped bilingual AIS context answers for annual limit, remaining balance, policy tier and number, medical network, membership status, default co-pay, category sub-limits and exclusions.
- Labeled policy-period balances in EGP and kept pending service choices and active-service follow-ups available through member reads. Directed claims, pre-approvals and provider browsing to the app or member portal.
- Added a sanitized contract fixture and regression coverage for field isolation, valid zero values, missing data, category exhaustion, explicit exclusions, response scope and cancellation. [Contract mapping and operator runbook](care-plus-phase2a.md)

## 2026-12-07 — Phase 2A operator acceptance and optional reads

- Recorded the 15 operator-reported synthetic Web checks, successful logout and initial OTP timeout observation. [Acceptance evidence and limits](care-plus-phase2a.md#operator-acceptance-record)
- Prepared GPS nearest-provider and single-claim reads behind independent default-off settings, with no Web, chat or inference registration. [Activation and fixture acceptance](care-plus-optional-reads.md)

## 2026-12-07 — Care+ benchmark v1

- Added the disclosed bilingual Core shadow benchmark, separately frozen local holdout and shared stage telemetry for Responses and Ollama.
- Retired legacy paid entry points. The first commercial smoke requires a dated approved manifest and an existing durable spend ledger. Validated the gate with mock transport and fake credentials. [Methodology and smoke runbook](care-plus-benchmark-v1.md)

## 2026-12-08 — Direct Luna and Haiku benchmark

- Prepared direct Responses and Messages transports for matching conversation, synthetic PNG and reviewed clinical evidence workloads. The existing Core, scanner and clinical safety boundaries stay in control.
- Bound each commercial run to the exact workload, model, account and approved price/corpus on the shared durable ledger. Mocked wires and full offline regressions passed. [Operator runbook](direct-model-benchmark.md)

## 2026-12-08 — Bounded Core reply composition

- Added a separate synthetic composition lane for approved bilingual phrasing and clause order after deterministic Core reads.
- Kept exact facts and session authorization in the application and added validated fallback for missing, unsafe or timed-out plans. Existing interpretation smoke stays at four requests. [Composition runbook](care-plus-response-composition.md)
- Completed deadline and session-expiry cancellation, kept terminology out of catalog search and separated invalid proposals from transport failures. Each disclosed wire replay preserved 103/103 facts in 27/27 application turns. Full local suite passed 329/329.

## 2026-12-08 — Approved pre-benchmark freeze

- Enforced provider usage validation and durable accounting stops. Added regressions for exact model identity, Anthropic workspace binding and cancellation settlement.
- Matched the evaluator's portal context to Core, preserved verified FAQ clarification context and distinguished session expiry from request timeout. Made optional examples truly optional in composition scoring.
- Verified 338/338 tests on Node 22.16.0 and 24.14.1. Replayed both stub providers across the six smoke combinations and both disclosed conversation and composition lanes. Recorded the frozen fingerprints and remaining gates. Antigravity cleared the snapshot and Nagy authorized publication to Draft PR #27. [Benchmark runbook](direct-model-benchmark.md#frozen-snapshot-fingerprints)

## 2026-12-10 — Windows diagnostic evidence ACL candidate (local)

- Matched the operator helper and evidence sink on exact trusted Windows SIDs. Added Windows regressions for Everyone, ALL SERVICES and an individual service SID, plus private-directory acceptance and pre-dispatch refusal.

- Added shared owner checks, Windows canonical-directory replacement checks, and rejection of occupied destination entries before creating raw evidence. Protected fixture creation and the offline acceptance procedure cover trusted ownership, untrusted owners, junctions and existing or dangling file symlinks. Managed sandbox fixture restrictions leave Windows acceptance open. [Evidence policy and procedure](direct-model-benchmark.md#proposal-diagnostics)

## 2026-12-10 — Care+ sanitized evaluation checkpoint (local)

- Retired raw diagnostic persistence in the operator helper and both conversation evaluation entry points. Legacy enablement is refused before dispatch or ledger activity. The checkpoint uses sanitized NDJSON comparison records and the existing approval and cumulative-ledger evidence. [Sanitized acceptance evidence](direct-model-benchmark.md#proposal-diagnostics)

## Care+ sanitized checkpoint CI follow-up

- Suppressed the Node experimental warning in the refusal test subprocesses so the exact stderr, exit, no-output and no-write assertions also work on Node 22.
- Marked the seven V0.6 diagnostic evidence paths as local operator files and kept them outside the repository. The benchmark implementation and corpus retain their accepted fingerprint.
