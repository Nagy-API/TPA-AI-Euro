# ADR 0009 — Direct Luna and Haiku benchmark

**Status:** Implemented locally for synthetic evaluation on 8 December 2026.

## Decision

Use Responses for GPT-6 Luna and Messages for Claude Haiku 5.5. Both accept the existing structured-inference request with a bounded PNG for the document lane. The evaluator translates only the vendor wire format. Compare the Core shadow, scanner, and clinical evidence workloads with separate datasets and scores.

Reuse the pilot ledger and reserve before dispatch. Bind each run approval to the provider, exact model, project or workspace, workload, cohort, implementation hash and dated pricing. Expansion requires a passed smoke and a fresh matching approval.

## Trade-offs

Conversation proposals have no Core dispatch authority. The document scanner still owns field extraction and review flags. Clinical outputs are scored from reviewed synthetic quotes and carry no decision authority. Vendor reasoning and image processing differ and must be recorded with the results. [Operator runbook](../direct-model-benchmark.md)
