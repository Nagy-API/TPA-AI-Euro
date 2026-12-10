# Care+ · WP1A review cover note

**Status on 30 November 2026** — Ready for Core Backend, Node and Security review. WP1A remains provisional and is pending owner sign-off.

Use the [existing WP1A approval package](care-plus-execution-plan.md#wp1a--core-coverage-contract) and its [provisional API examples](care-plus-api-proposals.md#first-read-example) as the review inputs. Review the [identity requirements](care-plus-api-proposals.md#trusted-identity-and-transport) and [safe error handling](care-plus-api-proposals.md#error-semantics-and-safe-client-behavior) alongside the wire examples. Some names differ from the older [V0.1 API draft](api-contracts.md). Agree a single canonical schema, field names and error mapping in WP1A.

| Owner | Decision or evidence needed |
| --- | --- |
| Nagy | Confirm scope, nominate reviewers and approve the exact implementation base after WP1A sign-off. |
| Core Backend and Product | Approve one read-only coverage operation, service taxonomy, policy version and freshness, authoritative values and units, mandatory qualifiers, and the distinction between unknown, excluded, zero and missing. Supply versioned request, response and error fixtures for the synthetic sandbox. |
| Node | Approve the verified-session and delegation handoff, actor and effective-member binding, logout, subject-switch fencing, cancellation propagation and safe channel release. |
| Security | Approve issuer, workload authentication, member, tenant, role, audience, purpose, scopes, expiry and revocation. Confirm Core reauthorization for every read, audit redaction and retention, and an offline negative authorization matrix. |
| AI and QA | Agree invalid and stale response behavior, deadline rules, deterministic rendering, and synthetic tests for denied, revoked, cancelled and malformed requests. Validate that credentials, identifiers and policy figures stay out of inference and ordinary logs. |

The integrated demo derives member and tenant from a synthetic verified session and validates mock coverage before rendering. The current backend port has no cancellation parameter for a Core read. The approved design must propagate cancellation to the backend and suppress late results after revocation, expiry or a subject switch.

After approval, use [WP2](care-plus-execution-plan.md#wp2--authorized-coverage-adapter) to inject one synthetic adapter behind `TpaBackend` at bootstrap. Keep the mock default. The adapter owns the approved authenticated coverage request and strict wire parser. The application owns post-read scope checks and deterministic release. Start with the agreed loopback stub and the shared contract fixtures. Recommended model and effort for WP1A and this identity-sensitive WP2 slice is **GPT-6.2 Sol — High**.
