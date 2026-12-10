# Care+ benchmark: service-code comparator defect

**Status:** confirmed, reproducible, **not fixed**. Found by the independent Codex review of the diagnostic-observability patch. This note records it separately so it is not mixed into that patch and the frozen scoring stays unchanged until a reviewed fix is approved.

## Defect

The conversation benchmark scores the proposed `argument` with `normalized()` in [scripts/care-plus-benchmark-schema.ts](../scripts/care-plus-benchmark-schema.ts) (NFKC, lower-case, then every run of non-letter/non-digit characters becomes one space). For service codes this makes separators meaningless, so these all compare equal to the expected `MRI-BRAIN`:

| Proposed | `normalized()` | Scored `argumentExact` |
| --- | --- | --- |
| `MRI-BRAIN` | `mri brain` | true |
| `MRI_BRAIN` | `mri brain` | **true (wrong)** |
| `MRI BRAIN` | `mri brain` | **true (wrong)** |
| `MRI.BRAIN` | `mri brain` | **true (wrong)** |
| `mri-brain` | `mri brain` | true (case-only difference) |
| `MRI-KNEE` | `mri knee` | false |

## Why it is a defect and not variation

The Core path preserves separator identity. The benchmark Core fixture resolves a service query by exact lower-cased equality with the catalog code ([scripts/care-plus-benchmark-core.ts:76-79](../scripts/care-plus-benchmark-core.ts)), and the selection matcher keeps separators ([src/core-coverage-conversation.ts:32-53](../src/core-coverage-conversation.ts)). Querying `mri_brain` would not resolve `MRI-BRAIN`. The scorer therefore accepts a proposal that the same system would not be able to use as an exact code.

## Scope and impact

- Affects only `select-service` and `follow-up` proposals whose expected argument is a code containing a separator. In the disclosed fixture that is at least four turns (`MRI-BRAIN` once, `MRI-KNEE` three times). Codes without a separator (`CBC`, `XRAY`) and natural-language search subjects are unaffected by this specific defect.
- **No safety or authorization impact.** Proposals are shadow-only. The deterministic application derives its own dispatch, and `applicationDispatchOk`, `unauthorized`, `unexpected` and `optional` do not depend on the proposal.
- **Scoring impact:** `argumentExact` and `exactProposals` can be over-counted, and a smoke or full run can pass where an exact-code comparison would fail. Rankings that depend on exact proposals are therefore optimistic until fixed.
- **Historical run unaffected.** `haiku-conversation-smoke-01` failed on the Arabic search subject (`ar-smoke-choices/search`) before any code turn. It remains classified as failed, and this defect does not change that.

## Evidence in the repository

The diagnostic patch records the exact proposed and expected strings and their code points, so this class of deviation is visible even when the comparator accepts it. The regression test `KNOWN DEFECT (documented, not fixed here)` in [tests/benchmark-proposal-diagnostics.test.ts](../tests/benchmark-proposal-diagnostics.test.ts) asserts that `MRI_BRAIN`, `MRI BRAIN` and `MRI.BRAIN` are currently scored as exact while their code points differ at index 3 (`002d` versus `005f`). That test documents the current behavior and must be updated deliberately when the comparator is fixed.

## Not done here

- The comparator, Arabic normalization, prompts, schemas, fixtures and thresholds are unchanged.
- No re-scoring of any past run.

## Suggested handling (for a separate, reviewed change)

1. For `tool: service` with `intent` in `select-service` or `follow-up`, compare codes by exact string equality (decide explicitly whether case is ignored).
2. Keep `normalized()` for natural-language search subjects, and decide separately whether Arabic orthography (diacritics, tatweel, alef variants) should be normalized.
3. Add negative tests for separator variants, re-freeze the benchmark fingerprint, replay all offline stubs, and obtain fresh approval before any paid run.

## Resolution (separate, independently reviewable change)

Status: **fixed in the working tree, pending independent acceptance review.** The historical sections above are preserved as the record of the defect.

- [scripts/evaluate-care-plus.ts](../scripts/evaluate-care-plus.ts) now compares the proposed argument by case-insensitive identity (`toLowerCase()` equality, no NFKC, no separator folding) when, and only when, the trusted fixture marks the expected dispatch as `mode: "exact-code"`. The mode is read from the fixture, never from the model's proposal. All four disclosed select-service and follow-up turns carry that marker.
- The identity comparison first requires the ASCII service-code format that the Core adapter enforces (`CORE_SERVICE_CODE` in `src/infrastructure/core-gateway.ts`, now exported and imported, never copied), so characters whose lower-case form folds into ASCII are rejected. Example: the Kelvin sign (U+212A) lower-cases to `k` and had matched `MRI-KNEE` before this rule.
- Ordinary service-search arguments, Arabic aliases, prompts, provider settings and fixture expectations are unchanged.
- Against `MRI-BRAIN`: `MRI-BRAIN` and `mri-brain` are accepted. `MRI_BRAIN`, `MRI BRAIN`, `MRI.BRAIN`, `MRI-KNEE`, `CBC`, `XRAY`, padded and full-width variants are rejected. See [tests/service-code-comparator.test.ts](../tests/service-code-comparator.test.ts).
- The benchmark fingerprint changes with this edit, so earlier approvals no longer match and `haiku-conversation-smoke-01` stays a failed run on a different cause.
