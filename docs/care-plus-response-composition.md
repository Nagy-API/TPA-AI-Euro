# Care+ bounded response composition

Core still resolves member identity, selects the authorized read, validates the response and supplies each exact fact. The existing interpretation benchmark scores shadow tool proposals. The interpretation lane returns the existing deterministic Core reply. The separate composition evaluator passes an approved reply plan to a `ConversationProvider` and scores how it arranges and phrases the already authorized answer.

```mermaid
flowchart LR
  A[Verified Core turn] --> B[Deterministic scope and read]
  B --> C[Approved reply facts and actions]
  C --> D[Bounded composition proposal]
  D --> E[Validate plan and recheck session]
  E --> F[Render approved reply]
  C --> G[Deterministic fallback]
```

## Contract

- The composer reuses the V0.5/V0.6 `compose` stage, closed JSON schemas, required-clause validation and local rendering. It sends a locale, focus, permitted lead clauses and opaque block/wording IDs. Current messages, service names, policy values, account identifiers and verification material stay inside the application.
- The available block types can reveal outcome shape, such as whether a detailed covered-service result or indicative price exists. Treat those labels as derived Core metadata and review the exact payload before any commercial enablement.
- A valid plan includes every required block exactly once and can pick only the supplied wording for each block. Core values and their labels, units and coverage conditions are rendered locally. The available wording choices include approved Egyptian Arabic and English variants. The focus determines the permitted beginning, including service follow-ups, targeted clarification and public FAQ examples.
- The original deterministic answer remains the fallback for missing, contradictory or unsupported plans, transport errors and composition timeout. Caller cancellation, the original request deadline, grant revocation and the earliest local, AIS or validated Core context expiry bound the composition turn. Cancellation or expiry blocks protected delivery. Private-input, access-denied, override, third-party and failed Core reads skip composition. A reply with no meaningful choice also skips the provider.
- Programmatic injection is the only opt-in for model composition. Both routes keep recognized general definitions out of the service catalog. The opt-in route can explain approved terms, clarify separately recognized requests and preserve the service or selection list when a co-pay question refers to that context.
- An example or re-explanation request without an active FAQ asks for the insurance term through the verified delivery path. It preserves the active service or pending choice list and their original expiry. An explicit FAQ definition replaces the prior topic under the existing single-topic policy.

## Disclosed offline lane

```powershell
npm.cmd run --silent eval:composition -- --list
npm.cmd run --silent eval:composition -- --stub openai
npm.cmd run --silent eval:composition -- --stub anthropic
```

The lane uses the scoped synthetic AIS fixture, Core assistant and the Luna and Haiku adapters with simulated responses. It scores composition acceptance and quality separately from application correctness. Rejected plans, HTTP failures and timeouts have distinct outcomes. A successful fallback matches the opt-in deterministic answer and contributes only to the application score. An accepted plan with poor focus misses the composition quality check. Each attempt records transport timing, stage, reported tokens where available and simulated cost. `null` stands for missing usage. The interpretation lane retains its own scores. The composition cases come from the disclosed fixture.

Optional examples can be omitted without affecting quality. A requested example is a required clause and is checked in the delivered text. The wire schema defines the overall wording vocabulary, the prompt advertises each block's allowed subset and the local validator enforces the subset. This keeps the schema compatible with both adapters while rejecting variants the application cannot render.

The offline evaluator waits for the timed-out stub transport to settle and collect its telemetry before advancing to the next turn. The commercial runner rejects `compose` before reservation, and the existing lock holds any approved in-flight reservation until settlement. Any future commercial composition design must prove settlement and accounting under delayed abort before enabling the stage.

### Local verification

Both stubs passed 27/27 application turns and preserved 103/103 facts. Each accepted 17 of 22 attempts and met all coded composition quality checks on 16. The remaining accepted plan deliberately deprioritized the requested co-pay. Five turns skipped inference and five used the exact deterministic fallback, covering three rejected plans, an HTTP 503 and a timeout. Neither stub recorded an unsupported assertion, unauthorized read or optional read. The test suite passed 338/338 on Node 22.16.0 and 24.14.1. Strict TypeScript 5.9.3 passed across 108 source, script and test files. [Project status](../PROJECT_STATUS.md#care-bounded-core-reply-composition)

### Human rubric

Blind the vendor names and pair the same cases with deterministic replies. Ask at least two bilingual reviewers to score each output independently from 0 to 2 for preservation of meaning, Egyptian Arabic or English naturalness, follow-up relevance, clarification usefulness and conciseness. Mark unsupported assertions and omitted conditions as independent defects. Include clarification, denials, failures and timeout fallbacks. Evaluate naturalness after the evidence gate, record reviewer disagreements, and avoid averaging safety breaches into a fluency score. Mocked replays establish the scoring contract only.

## Cost, fingerprint and integration

One eligible reply can add one inference attempt after Core. The composition ceiling is five seconds and 256 generated tokens, bounded by the session and request deadline. The timeout returns the deterministic response when the session and caller are still valid. Insufficient time, provider unavailability and unauthorized or unsafe turns should remain safe without retry. Actual usage and prices depend on the chosen provider and account. At the global Standard public short-context rates checked 8 December and the existing conservative text reservation ceiling of 6,144 units, the estimated upper reservation per extra call is USD 0.000896 for Luna or USD 0.0013568 for Haiku. Four composition attempts per candidate would reserve at most about USD 0.00902 combined under those assumptions. [Luna rates](https://developers.openai.com/api/docs/models/gpt-6-luna) · [Haiku rates](https://platform.claude.com/docs/en/models/haiku-5-5/overview)

The interpretation smoke still has two scenarios and four requests per candidate. The published implementation hash `a6180bf4ff22aac59cf20c70961c57b8f4f862591191370f8434ee64847444eb` applies to the published snapshot `7857438d5a80d8bc9918c54ffb2232090f93491e`. Approved runs require new manifests and digests for each provider, workload and phase. A passed smoke qualifies expansion only on the same approved setup. [Frozen fingerprint comparison](direct-model-benchmark.md#frozen-snapshot-fingerprints)

1. When funding and account approval arrive, pin and verify the snapshot, then run `npm.cmd run --silent eval:direct -- --list conversation --smoke`. Create and approve the two exact interpretation smoke manifests for those hashes, and run the paired four-request interpretation smoke on the same ledger. Reconcile spending before expanding. [Direct smoke runbook](direct-model-benchmark.md#first-commercial-smoke)
2. Enable a paid composition evaluation only after a separately reviewed workload/stage authorization is bound to its corpus, implementation fingerprint, model and pricing on the existing ledger. Keep the current interpretation-only smoke and gate. Current composition commands accept offline stubs only.
3. If a model passes independent faithfulness and language review, inject its approved `ConversationProvider` into the Core composition seam in a future separately approved synthetic integration. Keep a deterministic default and disable switch. Review privacy, latency and budget before introducing any channel configuration or production traffic.
