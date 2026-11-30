# ADR 0007 — Compose conversational inference at the channel boundary

**Status:** Implemented for the local synthetic architecture checkpoint on 30 November 2026.

## Context

Web and WhatsApp selected their conversational provider separately. The conversation application also loaded the module that implemented the Hub HTTP transport to access its deadline error and runtime record check.

The integration baseline is `10b9db984ae36dd13f874121759ad23eb7a72a8e`. [Integrated Draft PR #25](https://github.com/Nagy-API/TPA-AI-Euro/pull/25)

## Decision

- **Composition.** Web startup and WhatsApp startup use the same local-provider factory for `hub` and `ollama-v05`. It validates each mode and the existing model or profile, then injects a structurally compatible `ConversationProvider`. The Web composition function accepts a programmatic factory so a test can substitute a provider through the actual startup path.
- **Application and domain.** `CoverageAssistant` and `ConversationExperiment` consume the neutral inference port and deadline error. Session checks, evidence corroboration, scoped reads and deterministic reply rendering stay in the existing flows. Core owns coverage facts. The synthetic demo uses the existing scoped mock backend.
- **Infrastructure and failures.** Hub, direct Ollama and the Responses evaluator adapter share the same inference contract and bounded HTTP JSON reader. The application validates each returned proposal and maps a missing or invalid interpretation to the existing safe response. Composition outcomes, Responses attempt metrics and WhatsApp failure categories stay on their existing observer hooks.
- **Scope.** Fixture remains the Web default. Legacy selector modes retain their startup gates. OpenAI Responses remains evaluator-only with its existing manifest approval, opt-in and budget checks. OCR and clinical ordering retain their own ports and evidence review requirements.

```mermaid
flowchart LR
  Config["Environment and typed factory"] --> Boot["Web and WhatsApp bootstrap"]
  Boot --> Channel["HTTP and WhatsApp adapters"]
  Boot --> Local["Hub or Ollama adapter"]
  Channel --> App["CoverageAssistant and ConversationExperiment"]
  App --> Domain["Verified scope, grounded rules, deterministic reply"]
  App --> Inference["ConversationProvider and deadline error"]
  Local --> Inference
  Eval["V0.6 evaluator"] --> Responses["OpenAI Responses adapter"]
  Eval --> App
  Responses --> Inference
  App --> CorePort["TpaBackend coverage port"]
  Mock["Scoped mock backend"] --> CorePort
```

Arrows show compile-time dependencies. Bootstrap injects concrete runtime implementations. The application imports the neutral port. Provider selection lives in bootstrap, and HTTP transport lives in the outbound adapters.

## Verification and next scope

The dependency test loads the conversation application's actual ESM dependency graph. The Web composition tests inject a stub for both local modes, exercise real loopback HTTP and prove that unauthenticated, unavailable and incompatible cases make zero protected reads. A structurally incompatible factory fails at startup.

Next, agree one delegated identity grant and one synthetic Core coverage read with the Core, Node and Security owners. Implement strict request and response mapping behind `TpaBackend`, reauthorization and cancellation, then compare its behavior against the existing mock contract.
