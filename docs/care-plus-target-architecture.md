# TPA Care+ proposed AI architecture

29 November 2026 · Proposal for Nagy, Core, Channels and Security review

Keep the TypeScript service modular. Use the existing conversation resolver and deterministic reply path for member coverage. Introduce a trusted identity boundary and a typed Core read port first. Add extraction and clinical summarization as separate modules and job types with their own data policy. Decide on process separation when attachment isolation, compute, queue or scaling requirements warrant it. [Current architecture](architecture.md) · [Audit](care-plus-srs-audit.md) · [Contract proposals](care-plus-api-proposals.md)

```mermaid
flowchart LR
    M[Member or provider] --> N[Node channel and verified identity flow]
    N -->|Scoped turn| A[AI intake and conversation resolver]
    A -->|Authorized read| C[.NET Core APIs and policy engine]
    S[Approved attachment storage] --> O[Document extraction worker]
    C -->|Case snapshot and job authorization| O
    C -->|Case snapshot and job authorization| P[Clinical summary worker]
    O -->|Validated draft with evidence references| C
    P -->|Validated draft with evidence references| C
    C --> D[Doctor workbench and human signature]
    C --> DB[(Core database and ledgers)]
    A --> E[Data release policy and inference adapters]
    O --> E
    P --> E
    A --> T[Redacted telemetry and security audit events]
    O --> T
    P --> T
```

## Conversational orchestration

1. **Node and Core establish scope.** The channel verifies the transport event, then uses the trusted identity flow to establish the member, tenant, active subject, consent state and channel session. Staff and providers use separately scoped sign-in and case relationships. Subject selection and escalation are explicit channel or Core workflows.
2. **Intake validates the turn.** Limit input, attach an overall deadline and trusted correlation ID, bind context to the verified actor, tenant, subject and session, and reject invalid scope before provider or Core access. Provide Egyptian Arabic and English replies, approved vocabulary and messages, Arabic digit normalization where needed, and handling of mixed-language questions. Keep actor/subject identity, OTPs and credentials out of inference inputs. Store only necessary approved dialogue labels and use short expiration. On logout, expiry, revocation or subject switch, invalidate context and in-flight responses. Serialize overlapping turns per scope or reject them predictably.
3. **Provider proposes, application verifies.** Classify intent and return an allowlisted tool proposal or typed abstention. Strict local schemas and evidence from the current turn and bounded context govern dispatch. Missing category, ambiguous procedure, indirect scope change or conflicting evidence leads to clarification. A corroboration call can improve precision and remains within the same request budget. When a protected read is warranted, attach trusted authorization and recheck scope before publishing the result.
4. **Core returns authoritative facts.** Core validates authorization on every operation with current entitlement and scopes. Its engine owns policy terms, costs, tier and network, current balances, tariffs, ledgers, and decision status. The AI service has no database connectivity or policy-write capability. Validate wire schema and domain invariants, then render exact financial and policy facts from the backend. Approved blocks may be reordered by a model using labels. Required conditions, sources, timestamps, unknowns and escalations are controlled by application code.
5. **Safe resolution works without model output.** Offer approved clarification, verification, channel-safe referral or temporary-unavailability messages. A referral only claims delivery after the owning channel acknowledges it. Review any added tool individually for release rules, auth scope, output validation and failure behavior.

## Inference boundary and provider selection

Retain `ConversationProvider` for bounded schema-based conversation stages. Add document or summary ports when real workloads need them. An adapter receives a data-release decision, typed purpose, registered model/config, bounded inputs and deadline. Normalize errors, cancellation, limits and usage downstream. Validate every output locally. Keep raw provider payloads and undocumented fields outside the product contract. Direct Ollama and Local AI Hub are tools for synthetic experiments. Egypt-hosted and commercial candidates are separate deployments to evaluate per workload. OpenAI Responses is one evaluation candidate. Select a provider only after quality, latency, capacity, privacy, data residency, retention and cost evidence.

Compare approved candidates against the same held-out cases and pin model, serving mode, limits and prompt/config version. Use input and output budgets, concurrency limits, per-run spending guard and a disabled-by-default commercial path. An inability to enforce the applicable data release, timeout, spend or safe fallback policy stops the stage. A fallback provider requires its own approval for the same data and purpose. [V0.5 ADR](decisions/0004-bounded-conversational-composition.md) · [Responses ADR](decisions/0006-commercial-responses-adapter.md)

## Document extraction and clinical summary

**Smart Document Scanner.** Core/Node authorize upload, associate it with a tenant and case, and store files in the approved encrypted attachment environment. Quarantine and validate file size, media type and page limits before the worker sees the document. A short-lived, narrowly scoped access grant resolves only an authorized immutable attachment version. Process OCR and vision within the approved boundary. Return structured verbatim fields, provenance per page or region, uncertainty and partial results for review. Retain the original under Core policy and keep correction history in the workbench. An uncertain dosage, date, quantity or requested procedure remains unresolved until a human verifies it. The first slice handles one approved image class with synthetic input.

**Clinical Pre-Screening Summarizer.** Core assembles an authorized case snapshot including verified extraction, allowed historical context and separate deterministic benefit/tariff data. The AI returns an evidence-linked draft containing documented concern, requested service, relevant source facts, conflicts, missing items and evidence references. Represent suspected findings as documented suspicions. Keep policy facts separately labeled and source-linked in the workbench. Missing, stale or contradictory evidence yields review or abstention. Diagnosis, treatment recommendation, suggested approval/rejection, amount allocation, signature and final action are excluded from the summary schema. The assigned clinician sees the original evidence and independently reviews or edits the draft. Core revalidates the latest snapshot and records the human decision using the established workbench and policy workflow.

For both jobs, reauthorize the workload and case when processing and before exposing output. Scope idempotency to tenant, case and input version. Version the schema, prompt and model. On an attachment or case revision, supersede the previous output and require review of the current draft. Keep clinical content out of general traces or queues that lack the required protections.

## Security, privacy and observability

| Boundary | Required control and acceptance evidence |
| --- | --- |
| Authentication and object authorization | Trusted issuer and intended audiences, short lifetimes, purpose/scopes, revocation strategy, explicit own/dependent entitlement, provider/clinician case grants and Core reauthorization. Verify unsuccessful or expired login, stale sessions, wrong tenant, wrong role, revoked grants and object references, and zero protected output on deny. |
| Model inputs and outputs | Data-class allowlist, deterministic minimization, scoped tokenization where appropriate, prevention of credentials or medical identifiers reaching providers, and safe fallback when policy is uncertain. Treat model proposals, OCR text, attached documents and retrieved fields as untrusted input. Output validation and tool dispatch stay in trusted code. |
| External processors | Security and legal/privacy review phone routing with SMS/Meta, cloud model input, storage, retention, deletion, geography, processor terms and permitted fields by purpose. Escalate uncertain WhatsApp disclosures to the secure portal. A simulator label, masking alone or a provider request flag cannot establish compliance. Applicable law, executive rules and regulatory obligations are owner decisions. [Egyptian Personal Data Protection Center](https://pdpc.gov.eg/) |
| Document safety and retention | Approved file intake, encrypted storage and transit, controlled access and key ownership, short-lived attachment grants, retention/deletion, access logs and case versioning. Allowlisted storage only. Secure document or thumbnail display stays inside the authenticated portal. |
| Network and privilege | Service identities, encrypted service-to-service requests, restricted destinations and read scopes, dedicated environments and egress controls, per-role permissions, rate limits, queue bounds and deadlines. Verify unauthorized calls make zero releases and state changes, including on retries and revocation races. |
| Telemetry and audit | Export pseudonymous request/trace IDs, stage, tool family, route/result/error categories, refusal reason category, duration, token use, cost estimates, fallback and correlation. Core/Security record attributable scoped actions in an access-controlled immutable audit sink with a governed retention policy. General logs exclude raw transcript, raw attachments, tokens, identifiers, balances and clinical payloads. Control metric cardinality and role-restrict trace access. |
| Operational acceptance | Independently exercise test cases across channels, identity, network boundaries, storage and the workbench. Security owns separate pre-pilot and pre-full-launch assessments. The medical lead reviews clinical outputs. Observe denial and provider failures, degraded behavior, conversion of Core failures to safe replies, audit integrity, and rollback to verified deterministic behavior. |

Existing repository ADRs remain evidence of local experiments. After sign-off, record new durable decisions for Core delegation, external-processing policy and job boundaries in ADRs. [Identity ADR](decisions/0001-ai-boundary-and-identity.md) · [Security checklist](security-and-privacy.md)
