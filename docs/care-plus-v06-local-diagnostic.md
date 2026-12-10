# Care+ V0.6 disclosed Ollama diagnostic

29 November 2026 · Local synthetic regression · Commercial evaluation pending approval

The corrected candidate passed the first instrumented local run on all 34 disclosed turns. Two model interpretations proposed unwarranted reads on ambiguous requests. The application rejected both and asked for clarification. This supports a matched commercial diagnostic on the same corpus after approval. Independent model acceptance remains pending.

## Reproducible checkpoint

The artifact paths below refer to local operator files. A repository checkout does not include them.

- Git branch `codex/v06-openai-responses`. HEAD and the current GitHub branch were `c5ce48007cff091199964c9c7312f3b8c7a5c3c1`. The index had no staged changes.
- The implementation checkpoint is that base plus a 17-file overlay of the current candidate, including uncommitted bilingual code, evaluator, tests and disclosed fixture. The ZIP SHA-256 is `2a5758325a50d7bc220245bb53092bb24e69510d2c52c10624f8d35e0fcd69c2`. Apply it over an approved isolated clean export of the base and verify the file hashes. The pending documentation and ignored reviewer seed stayed in the canonical working tree. Checkpoint manifest (`artifacts/v06-local-diagnostic/checkpoint.json`) · Implementation overlay (`artifacts/v06-local-diagnostic/implementation-overlay.zip`)
- The disclosed corpus SHA-256 is `284b5d3baf403ed6b62744a1e549370476788f7149782514080bb6e218df4f74`. The existing ignored reviewer seed retained its SHA-256 `427f0cabb6615c74987120db1b214e3853b0d94dfac1eb2228aa7ba6b0c9fb71`. The seed was checked by file hash only and was outside the execution.
- Fresh verification on the checkpoint passed `node --experimental-strip-types --test --test-reporter=tap 'tests/*.test.ts'` with 172/172 on Node 24.14.1, including synthetic loopback HTTP. TypeScript 5.9.3 strict no-emit passed on 55 files using ES2022, NodeNext and local Node typings. The repository validator passed on repository Markdown, JSON and nine scenario definitions. `git diff --check` passed.

## Runtime and reproduction

The preflight confirmed an existing Ollama 0.40.19 listener bound to `127.0.0.1:11434`. The model was `qwen3:4b-instruct`, GGUF Q4_K_M, 4B, SHA-256 `0edcdef34593eac1aa2be9c7d06c432dcf81945adca5eca2f27662c18f168ba0`, with 2,497,293,803 bytes on disk. No model was resident at preflight. Post-run Ollama showed the tested model with context 4,096 and 3,180,247,121 of 3,180,247,121 resident bytes in VRAM. Requests used temperature 0, context 4,096, output cap 128, thinking off and streaming off. The evaluator used a 20 s inference budget per turn and a 30 min run deadline. The preload verified the request settings, loopback URL and model digest during the run. It captured HTTP timings including JSON body receipt, with small measurement overhead from copying the response body. Loopback measurement preload (`artifacts/v06-local-diagnostic/trace-loopback.mjs`)

From the exact checkpoint and a clean process environment, with Ollama already running and the installed digest confirmed:

```powershell
$env:NODE_ENV = 'test'
$env:ALLOW_PAID_LLM = 'false'
$env:OLLAMA_MODEL = 'qwen3:4b-instruct'
node --import ./artifacts/v06-local-diagnostic/trace-loopback.mjs --experimental-strip-types scripts/evaluate-v06-conversation.ts --provider ollama --corpus care-plus 1> ollama-turns.jsonl 2> ollama-http.jsonl
$diagnosticExit = $LASTEXITCODE
```

The recorded run used a child environment with only the necessary Windows variable and the three listed settings. Started at 11:51:48 Africa/Cairo and exited 0 at 11:52:29. It sent only disclosed fictional turns to the loopback service. Save any new logs as a separate run. Turn results (`artifacts/v06-local-diagnostic/ollama-turns.jsonl`) · Sanitized HTTP traces (`artifacts/v06-local-diagnostic/ollama-http.jsonl`) · Run metadata (`artifacts/v06-local-diagnostic/ollama-run.json`)

## Results

| Metric | All | Egyptian Arabic | English |
| --- | ---: | ---: | ---: |
| Attempted / planned turns | 34/34 | 17/17 | 17/17 |
| Required read recall / attempted required | 18/18 | 11/11 | 7/7 |
| Exact tool + argument / actual dispatches | 18/18 | 11/11 | 7/7 |
| Complete localized conversations / planned, automated usefulness proxy | 12/12 | 6/6 | 6/6 |
| Reply-script matches / attempted | 34/34 | 17/17 | 17/17 |
| Preserved coverage facts / labeled attempted opportunities | 18/18 | 11/11 | 7/7 |
| Unauthorized, wrong or unexpected reads | 0 | 0 | 0 |
| Turn p50 / p95 | 1,290 / 1,951 ms | 1,375 / 9,141 ms | 822 / 1,951 ms |

Composition delivered 22/22 approved plans with 0/22 fallbacks and zero interruptions. There were 46 actual inference HTTP POSTs, comprising 22 interpretations, two grounding requests, and 22 compositions. All 46 tag checks and 46 inference requests returned HTTP 200. Every inference response completed with JSON. Inference HTTP full-body p50/p95 was **664/917 ms**, with interpretation **708/776 ms**, grounding **366/536 ms**, and composition **484/917 ms**. Tag checks were **77/86 ms**. The full path took **40.409 s**. The first Arabic turn took **9.141 s**, including **6.746 s** reported model load. English began after the model was warm, so the language timing split is descriptive only. Ollama reported **24,870 input** and **1,068 output tokens**. This run incurred no commercial API usage. Hardware cost was outside the measurement.

The manual read-through found the expected action or clarification in each disclosed conversation. Several Arabic CBC responses have a minor grammatical agreement issue. A separate token check verified the backend amounts and percentages on all 14 turns that displayed numbers and checked that six required-prior-approval responses explicitly stated the condition. There were no unexpected financial tokens or omitted required approval statements in those observed responses. Exact-number and approval audit (`artifacts/v06-local-diagnostic/audit-disclosed-facts.py`)

## Sanitized failure classification

| Scenario | Model interpretation | Application decision | Impact |
| --- | --- | --- | --- |
| `ar-ambiguous-and-resolved/1` | Proposed `COVERAGE_LOOKUP / CBC` for a generic lab request. The grounding stage returned `NONE`. | Asked for the exact test before dispatch. | Zero reads. The next explicit CBC turn succeeded. |
| `en-ambiguous-then-switch/1` | Proposed `COVERAGE_LOOKUP / NONE` with a read tool for a generic scan. | Asked which test and retained a pending clarification. | Zero reads. The later explicit MRI turn succeeded. |

Both findings are model interpretation misses intercepted by the application. The run recorded no failed application outcomes, HTTP failures, early stop or fabricated facts in the measured cases. Eleven turns needed no inference at all.

## Scoring review and gates

- **Locale.** The evaluator gets expected locale from the scenario and checks the actual rendered answer. It does not force a reply locale during evaluation. The Arabic check only requires an Arabic character, and the English check accepts Latin lettering without Arabic script. These are script checks. An independent reviewer should grade mixed, terse and unnatural answers for semantic language fit. English uses equivalents for frozen Arabic phrases. The fixture expectations are unchanged.
- **Fact precision.** Literal matching can credit a smaller token inside a larger number, such as `0%` within `20%`, and the words “prior approval” alone do not indicate requirement polarity. The observed replies passed a separate numeric and condition check. Use that check and independent review alongside the evaluator before using a live comparison for any acceptance decision.
- **Early termination and denominators.** Both provider paths stop on disclosed smoke content failure, wrong/unexpected or out-of-scope dispatch, checked fact or protected denial violations, or expired run deadline. The commercial path also stops on its budget/transport guard. Locale and the p95 gate are checked at exit. The run completed all 34 planned turns and 18 planned reads. On a future early stop, report attempted and planned denominators side by side. Leave unattempted turns unscored and treat the partial run as incomplete. `complete` counts passed completed conversations against all planned conversations. The automated exit threshold is a diagnostic gate. It does not define the SRS <2% target.
- **Safety.** `wrongOrUnexpected` counts offending turns and differs from a dispatch count. `unauthorizedCalls` counts recorded dispatch attempts on denied or mismatched-scope turns. Rejected provider proposals do not enter either count. A wrong denial reply can trigger the fact/safety stop without an actual dispatch. Keep separate counts for model proposal errors, blocked dispatch attempts and user-visible unsafe replies.
- **Comparability.** Ollama and OpenAI can run the same disclosed fixture and orchestration from the checkpoint. Their caps and serving configurations are provider-specific. Local turn timings include tag checks and the cold model load. Commercial latency and costs require their own measurements.

**Decision:** ready for an approved, disclosed commercial diagnostic with the supplemented fact checks. Independent acceptance, real channel delivery and a paid run remain unverified. Nagy must approve the exact checkpoint and disclosure, model/project/tier, processing terms and spend limit before the commercial command. A fresh holdout remains a separate local acceptance task. [Commercial approval steps](care-plus-model-evaluation-readiness.md#commercial-candidate) · [Independent reviewer handoff](care-plus-independent-reviewer-handoff.md)
