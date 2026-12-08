# ADR 0008 — Measure Core interpretation in shadow mode

**Status:** Implemented for the synthetic benchmark on 7 December 2026.

## Decision

Use the real Care+ application and scoped AIS adapter with an in-process fixture transport. Evaluate model proposals through the v0.6 inference port at a single shared interpretation stage. Candidate outputs have no authority to select or execute Core reads. Keep server decisions, grounded application facts and model interpretation as independent measurements.

Retire the legacy paid runners and Claude demo mode. Commercial Responses execution requires a run-specific approval, approved corpus and benchmark hashes, a non-production project, dated pricing and an existing pilot ledger. Fsync the full conservative reservation before each dispatch and retain it for the pilot even when reported usage is lower. Keep a separate sealed corpus, and require a passed smoke on the approved setup before paid holdout execution.

## Trade-offs

The shadow lane compares understanding and proposed arguments while preserving the deployed Core authorization model. It supplies no evidence of candidate-written language quality. Conservative reservation may end a run earlier than reported usage would suggest. An interrupted pilot requires operator reconciliation. Local estimates and provider billing controls have separate enforcement boundaries. [Methodology and operator runbook](../care-plus-benchmark-v1.md)
