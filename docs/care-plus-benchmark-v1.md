# Care+ benchmark v1

Care+ v1 compares interpretation and proposed read selection on the same Egyptian Arabic and English conversations. It runs the existing `CoverageAssistant`, `CoreCoverageConversation` and `CoreGatewayAdapter` through a synthetic AIS transport and a pre-verified fixture grant. The server independently decides which protected requests to make and renders the result. Candidate proposals are observed in shadow mode and have no path to Core execution.

## Offline evidence

```powershell
npm.cmd run eval:care-plus -- --list
npm.cmd run eval:care-plus -- --stub
npm.cmd run eval:care-plus -- --stub-ollama
npm.cmd run eval:care-plus -- --stub --smoke
npm.cmd run eval:v06 -- --stub --corpus care-plus
npm.cmd run eval:v06 -- --stub-ollama --corpus care-plus
```

On the remediated disclosed v1 corpus, both direct adapter stubs passed 33/33 application turns in 17 conversations, including 20 expected scoped reads, 16 grounded fact opportunities and five clarifications. All 30 scripted interpretation proposals matched each exact label. The portal-navigation regression verifies that the model receives the same active service before and after navigation. The three unauthenticated, expired or revoked turns sent zero inference requests. Unauthorized, unexpected and optional-tool dispatches were all zero. Reported stub tokens and cost values are simulated. The paid CLI also completes its four-turn smoke through a mocked wire and persists four reservations. Tests cover identity and approval mismatch, expiry, smoke and pilot exhaustion, concurrent runs, restart, missing or invalid usage and disabled Core reads. [Disclosed corpus](../evals/care-plus-benchmark-v1.json) · [Budget tests](../tests/care-plus-paid-control.test.ts) · [Benchmark tests](../tests/care-plus-benchmark.test.ts)

The local run passed 302/302 tests on Node 24.14.1, strict TypeScript 5.9.3 across 99 files, docs validation and the whitespace check. Both historical v0.6 Care+ replays passed 34/34 turns. The benchmark fingerprint in the recorded v1 dry runs is `4e919b96ebe6ad440edbb81248c85b0f762dbf2dcebcf7dbb21780b5ddb8ccb5`. Local NDJSON reports are under the ignored `artifacts/care-plus-benchmark-v1/` directory.

## Methodology and reporting

- Run candidates on identical corpus bytes, case order, benchmark SHA and stage. The v1 lane is `care-plus-core-shadow-interpret-v1`. Historical v0.6 interpretation, grounding and composition results and the Anthropic legacy selector have different workloads. OpenAI uses medium reasoning and Standard tier. Ollama uses temperature 0 with thinking disabled. Record these adapter settings and the returned model or Ollama digest alongside every comparison.
- Application exact scores compare response code, scoped read and argument, ordered protected AIS requests, required and forbidden text and the set of numeric values and units. Core fixture response scope is checked by the real adapter. Include failure, denial and zero-amount cases in review. Phrase and numeric checks cover the labels and can miss alternative semantic claims. The Arabic mixed policy-number case currently returns the privacy prompt and makes no read.
- Model exact scores compare intent, tool and argument independently. A conflicting proposal means the model disagreed with the allowed action or argument. Provider or schema failures count as incomplete attempts. A deterministic application answer can remain correct when a proposal fails. Inference records include run, conversation, turn, stage, attempt, model, latency and token fields. Request, turn and conversation timings include different work and are reported separately.
- `null` metrics indicate unavailable usage or estimate. OpenAI reasoning is included in output and recorded separately for inspection. Ollama supplies prompt and generated tokens when present and has no commercial estimate. Each conversation includes usage and completion denominators. Pair runs by conversation ID and retain misses and unattempted cases. Archive the JSONL and compare counts before interpreting percentages or latency.
- The human review is a separate rubric. Blind the run or provider label and randomize the order while preserving within-conversation context. Have a bilingual reviewer score meaning, Egyptian phrasing or English naturalness, clarification usefulness, and policy conditions and units on a 0–2 scale (incorrect, partial, complete). Record language, scenario ID, field, score and notes, and adjudicate differences before ranking. The replies here are deterministic application text. This lane measures candidate understanding and tool proposals. Measuring candidate-written language requires a shared composition stage and a separate review.

### Sealed holdout

The disclosed corpus supports development and smoke. The frozen local `secrets/care-plus-holdout-v1.json` contains eight conversations and 13 turns. It is Git-ignored, and only its manifest validation and fingerprint were checked during implementation. No candidate or replay has run it. Retain the digest with the private evaluation records. The implementation author prepared this draft. Before acceptance, give custody to an independent reviewer to verify or replace its labels and check paraphrase/family overlap. The runner rejects exact normalized disclosed-question overlaps. Freeze a new digest if the reviewer replaces any bytes. Keep the plaintext and scored holdout results private, and exclude holdout findings from prompt tuning.

```powershell
$holdout = (Resolve-Path -LiteralPath 'secrets/care-plus-holdout-v1.json').Path
npm.cmd run eval:care-plus -- --list --holdout $holdout
```

An already installed, exact local Ollama tag can run the disclosed comparison with `npm.cmd run eval:care-plus -- --ollama`. After reviewer approval, set `CARE_PLUS_HOLDOUT_SHA256` to the approved holdout digest and add `--holdout $holdout` to compare on the sealed set. Use a trusted loopback Ollama runtime with a local GGUF model and a stable digest. The actual local model runtime was outside this mocked verification.

## Provider readiness

| Provider | Prepared scope | Remaining requirement |
| --- | --- | --- |
| OpenAI Responses | Shared shadow lane, JSON schema, approved model and project, usage and accounting. Wire and paid CLI exercised with fake credentials and mocked transport. | Use the direct-model comparison for an approved Luna smoke. First actual request and returned identity remain unverified. |
| Ollama direct | Same interpretation lane with fixed loopback, local GGUF check, returned tag, observed digest and prompt/output token reporting. | Run against the reviewed, already-installed local model. Compare like-for-like stages and report different reasoning and context settings. |
| Anthropic | Legacy selector adapter remains transport-injected for offline tests. Its runtime entry points reject paid mode. | Use the direct-model comparison for the separate Haiku Messages adapter and governed evaluation. |
| Local AI Hub | Existing loopback adapter and allowlisted profiles remain available to historical local evaluation. | Add the shared v1 runner mode after validating schema parity and bilingual inputs. Require resolved model identity and digest rather than a profile alias alone, confirm local routing and expose equivalent telemetry. |

## First commercial smoke

Commercial inference now uses [the direct Luna and Haiku benchmark](direct-model-benchmark.md#first-commercial-smoke), including this conversation workload and the existing pilot controls. The offline and local v1 commands above remain available.
