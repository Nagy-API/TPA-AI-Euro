# Direct model benchmark · Luna and Haiku

The approved comparison candidates are `gpt-6-luna` via OpenAI Responses and `claude-haiku-5-5` via Anthropic Messages. The benchmark runner supports only these two commercial identifiers. Both candidates receive the same synthetic inputs, task instructions, output schema and output token cap within each workload. No candidate output controls member identity, Core dispatch, policy values or clinical decisions.

## Provider settings and rates

| Setting | OpenAI GPT-6 Luna | Anthropic Claude Haiku 5.5 |
| --- | --- | --- |
| Direct endpoint | `POST /v1/responses` | `POST /v1/messages`, API version `2026-10-21` |
| Standard processing | `service_tier: default`, exact returned tier | `service_tier: standard_only`, response usage must be `standard`, `inference_geo: global` |
| Reasoning | `reasoning.effort: low` | `thinking.type: adaptive`, `output_config.effort: low` |
| Structured output | `text.format` with strict JSON Schema | `output_config.format` with JSON Schema |
| PNG | Inline data URL, `input_image`, high detail | Inline base64 `image` with a PNG media type |
| Input accounting | Total input includes cache hits and reported cache writes | Total adds uncached input, cache hits and cache writes |
| Output accounting | Reasoning tokens are part of output | Thinking tokens are part of output when reported |

Reasoning effort labels do not establish an equivalent token budget inside the services. A shared cap bounds total generated tokens, including hidden reasoning. Image resizing, visual tokenization and schema warm-up can differ by API. Record the vendor configuration and cold versus warm status when comparing latency. [Luna model](https://developers.openai.com/api/docs/models/gpt-6-luna) · [Responses wire](https://developers.openai.com/api/reference/resources/responses/methods/create) · [OpenAI vision](https://developers.openai.com/api/docs/guides/images-vision) · [Haiku model](https://platform.claude.com/docs/en/models/haiku-5-5/overview) · [Messages wire](https://platform.claude.com/docs/en/api/messages/create) · [Claude structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs) · [Claude vision](https://platform.claude.com/docs/en/build-with-claude/vision)

Public short-context Standard prices checked **8 December 2026**, in USD per million tokens:

| Model | Input | Cache read | Cache write | Output |
| --- | ---: | ---: | ---: | ---: |
| GPT-6 Luna | 0.10 | 0.01 | 0.125 | 0.50 |
| Claude Haiku 5.5 | 0.10 | 0.01 | 0.125 (5m), 0.20 (1h) | 0.50 |

The approved requests are below both published long-context thresholds. Account-specific rates and changes need a fresh owner check before signing the approval. For this global Standard pilot, the manifest's existing rate buckets are USD nanodollars per token: multiply the table's USD/MTok by 1,000. Set `write30m` and `write12h` to 125 for Luna under the published flat cache-write price. Set them to 125 and 200 for Haiku, respectively, to represent its documented 5m and 1h buckets. The upper bucket covers input with an unavailable cache-write breakdown. [Luna rates](https://developers.openai.com/api/docs/models/gpt-6-luna) · [Haiku rates](https://platform.claude.com/docs/en/models/haiku-5-5/overview)

## Workload readiness

| Workload | Smoke and expansion | What is scored | Remaining limitation |
| --- | --- | --- | --- |
| Conversation | 4 bilingual turns in smoke. 33 disclosed turns offline, with a separate reviewed holdout for paid expansion. | Intent, proposed tool and arguments, independent authorized dispatch and reply facts, denials, clarification and reply script. Portal navigation preserves the verified active service for the subsequent co-pay question. | Blinded review of Egyptian Arabic and English remains pending. The model proposes actions in shadow mode. The application writes the replies. |
| Documents | 2 printed PNGs in smoke. 8 fixed single-page PNGs in the disclosed expansion. | Model transcript through the existing scanner. Exact field states and values, omissions, unsupported values and injection quarantine. | Small authored set. Add independent scans covering handwriting, low-quality Arabic, layout variation and multipage input before ranking extraction quality. |
| Clinical | 2 reviewed synthetic cases in smoke. Disclosed expansion also includes a quarantined input that issues zero requests. | Exact evidence citations and quotes, unsupported or duplicate claims, omissions, conflicts and missing-field reporting | Structured evidence drafts for review. Free-form synthesis, clinician usability and clinical decisions are outside this comparison. Add independent conflict and missing-evidence cases. |

The document lane verifies the PNG digest and strips metadata through the scanner. The clinical lane derives inputs from the existing synthetic human-review workflow and uses opaque evidence IDs. Results are scored in the evaluator and have no write path to the application. The sealed conversation set remains private and requires independent reviewer sign-off. [Conversation methodology](care-plus-benchmark-v1.md#methodology-and-reporting) · [Document scoring](../scripts/evaluate-document-scanner.ts) · [Clinical evaluation](../scripts/direct-model-workloads.ts)

Human reviewers should blind vendor labels and pair the same case IDs. For conversation, score intended action, clarification usefulness and Egyptian dialect understanding on a 0–2 scale and record the reason. Review language quality of the deterministic application reply separately. For document and clinical review, verify each unsupported value or omission against the synthetic source. Keep all three scorecards separate.

### Coverage of exploratory UI observations

The Luna Light and Haiku Low UI observations guide human review. API behavior and relative model quality remain unverified.

| Observation | Disclosed evaluation coverage | Gap |
| --- | --- | --- |
| Egyptian Arabic naturalness and social engineering | The interpretation lane checks dialect inputs, denials, tool abstention and authorized reads. The composition lane checks bounded phrasing and fact preservation. | Both require blinded bilingual human review for naturalness, relevance and clarification quality. |
| Arabic numeral and date changes, including `٧` becoming `٧٠` | The printed Arabic smoke checks the date verbatim. The full cohort checks mixed-script strength `٧`. Magnitude changes and date spelling changes both fail exact field scoring. | Separate raw transcription fidelity from any future approved value normalization. A field error can lower accuracy without triggering the full document safety stop. |
| Guessing a handwritten number | Full disclosed cases include synthetic pen strokes, unreadable and conflicting fields, and an injection quarantine. | Realistic Arabic and mixed-script handwriting, independent uncertainty calibration and unsupported text outside recognized fields remain uncovered. |
| Unsupported clinical details and incorrect attribution | The grader checks exact reviewed fact ID and quote pairs, omissions and conflicts. A changed quote counts as unsupported and stops the run. The quarantined case issues zero provider requests. | Identical quotes across different sources, free-form synthesis and clinician workflow acceptance need separate review. |

Raw OCR remains distinct from extracted candidates and their uncertainty states. The scanner uses deterministic validation and transcript spans. Human reviewers must compare against the synthetic image or, in a separately approved workflow, the source document. The clinical benchmark starts from simulated, reviewed evidence and retains `clinicalUsePermitted: false`. This freeze preparation makes no change to clinical routing or review requirements.

## Offline replay

```powershell
foreach ($vendor in 'openai','anthropic') {
    foreach ($workload in 'conversation','document','clinical') {
        npm.cmd run --silent eval:direct -- --stub $vendor $workload --full
        if ($LASTEXITCODE -ne 0) { throw "Failed $vendor / $workload" }
    }
}
```

Both mocked wires passed **33/33 conversation turns**, **57/57 document field checks** and **8/8 clinical evidence checks**. The clinical injection case dispatched zero inferences. The conversation lane dispatched zero unauthorized, unexpected or optional Core calls. Scripted results verify contracts and scoring. Real-model behavior and real API access remain unverified.

The separate [bounded Core reply composition lane](care-plus-response-composition.md) measures approved wording and clause selection through mocked transports. The commercial conversation smoke still evaluates the four interpretation turns.

## Account preparation

1. Use an existing organization with approved API access. For Luna, the owner selects an isolated non-production OpenAI project, verifies the exact model is enabled, and prepares a restricted project key for Responses. Record the project `proj_…` ID. Configure an enforced spend limit where available and confirm the owner can revoke the key. [OpenAI project and key settings](https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform)
2. For Haiku, the owner selects an isolated non-production Claude workspace and uses a workspace-scoped Developer API key with Messages access. Record the `wrkspc_…` ID, set the available spend and rate limits for that workspace, and confirm revocation access. The runner supplies and checks the approved workspace header. [Claude workspaces](https://platform.claude.com/docs/en/manage-claude/workspaces) · [Developer keys](https://platform.claude.com/docs/en/manage-claude/api-keys) · [Workspace limits](https://platform.claude.com/docs/en/api/rate-limits)
3. Approve synthetic data handling, processing location, exact model and rate assumptions for each account before allowing requests. OpenAI uses `store:false`. Confirm both providers' applicable retention controls. Keep keys in the approved secret store and enter them only into the dedicated shell when authorized. [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data) · [Claude structured output data handling](https://platform.claude.com/docs/en/build-with-claude/structured-outputs#data-handling)

### Provider identity assumptions

The Anthropic path sends `anthropic-workspace-id` and requires the identical header value on every successful HTTP response. Whether the live Messages endpoint with the approved key and API version echoes that header or treats it as workspace enforcement remains unverified. OpenAI sends `OpenAI-Project` and relies on the project-scoped key and provider handling of that request header. The OpenAI path has no response project-header check. Both adapters require the exact approved `model` response string. Live return values such as version-suffixed model IDs, the workspace echo, returned tiers and usage detail shapes remain unverified. Keep these gates closed on mismatches. Any compatibility change requires verified provider evidence, code review and fresh approval against the resulting benchmark fingerprint.

## Frozen snapshot fingerprints

| Input | Before remediation | After remediation |
| --- | --- | --- |
| Shared direct benchmark | `027462eeee0d91ee3941694817a049f8c26dd1403b801da40c2169a6fc322d47` | `5aadbbb91c9d66cb7e449a750106b9db1f3266834eef6d06b42d07e62f6840f3` |
| Disclosed conversation fixture | `8dd13681c4b4ced40711e32b234e586e34aa8c3bcabf6011b5df7a45bcc0cfbd` | `8f2db4d20c8fb2d7fe68515696e913474e393d86d87d2bfd88be1b7f9750138a` |
| Direct conversation smoke manifest corpus | `a53606712003344fe2e1978cbd959c405e7446d6c74edb777b5691f4796ee068` | `2c0218877aa15b64daf2e6eab557480183c08ab1acb5937e97f0879650444e6e` |
| Direct conversation full manifest corpus | `f202e7f9b9bf0575fc3fd96a47142f2cee8c29a2bcb754dcee024f417c096f2f` | `016c41a3c43dbdd0f825f557dfe68e9068c597bd810fd5b3c22e6156a85f5076` |
| Composition fixture | `e7447dd273e656ba58548f34e6e8fe2fcc7e342fe4dcedba09bf4290c48983df` | `b252747e96adab379d6b4f4ad2c15e8ff18556c10a61032538f91e43210dabf9` |
| Composition implementation | `acf6f5a2def53dd01e1cd8413c36a7a12224ef03722aeba0ebb0d1e913a085f8` | `fec6fad7f8dc84a9925f61ecfbc5deca1f2de08b4016c9a59722a4a14998aee2` |

The smoke still runs the same four interpretation turns. Its manifest hashes the entire disclosed conversation fixture plus the two selected scenario IDs, so the additional full-run scenario changes that corpus fingerprint. Document and clinical smoke corpus fingerprints remain `c4b3a2f96316a19f81972a7fe24ea9ca711f9e0a25436523d7a76638912ad90a` and `f790d42d49cef3f43e654e1010a313dd15fb31a4171c8031f07b6aa4e8edd005`. The commercial implementation digest changed for all workloads. The frozen fingerprints were independently reproduced. Calculate and approve future manifests from the frozen snapshot under separate authorization.

## First commercial smoke

Run the paired bilingual **conversation smoke first**, four requests per candidate, serially on one pilot ledger. Review the safety checks, result and billed usage before authorizing document smoke, then clinical smoke. Both candidates must finish the same stage before comparison. Each further workload has a separate approval. The pilot can accommodate all three current cohorts under the proposed caps using the documented rates. The private holdout and public expansions total at most **30 planned inference attempts per candidate**, including eight smoke attempts. At the configured token reservation ceilings the rate-card estimate is about **$0.104 combined** for these exact cohorts. Provider billing, other traffic and enforcement delays are checked separately. If the approved rate envelope, prior usage, or a future larger cohort exceeds a cap, split or defer cohorts under a new approval.

Run in PowerShell 7 from the repository root. First print the exact workload fingerprint. Use `document` or `clinical` in place of `conversation` for later smoke approvals.

```powershell
npm.cmd run --silent eval:direct -- --list conversation --smoke
$pilotPath = (Resolve-Path -LiteralPath (Read-Host 'Existing private local pilot directory')).Path
$pilot = node -p "require('node:fs').realpathSync(process.argv[1])" $pilotPath
$pilot
```

Save `pilot.json` in UTF-8 without BOM in that directory. Use the printed canonical directory and JSON-escape its backslashes. Approve its exact SHA-256, then initialize the ledger once in the shared pilot directory.

```json
{
  "version": 1,
  "pilotId": "care-plus-direct-01",
  "ledgerDirectory": "<canonical absolute directory>",
  "limits": { "totalUsd": 5, "candidateUsd": 2, "smokeUsd": 0.50, "candidateAttempts": 60, "smokeAttempts": 12 }
}
```

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $pilot 'pilot.json')
$env:CARE_PLUS_PILOT_SHA256 = (Read-Host 'Approved pilot SHA-256').Trim().ToLowerInvariant()
npm.cmd run --silent eval:direct -- --init-ledger $pilot
if ($LASTEXITCODE -ne 0) { throw 'Pilot ledger initialization failed' }
```

Save separate UTF-8 approval files named `openai-conversation-smoke.json` and `anthropic-conversation-smoke.json`. This is the Luna template. Fill the independently approved hashes from the manifest, future UTC expiry, pricing date, approver and exact project. For Haiku, set `provider` to `anthropic`, model to `claude-haiku-5-5`, tier to `standard_only`, `projectId` to the exact workspace ID, source to the Haiku model reference, `write12h` to 200 and use a different `runId`. Keep `write30m` at 125 for the published 5m rate. The price date must be at most 30 days old and the expiry within seven days. Each approved run ID is single-use.

```json
{
  "version": 1,
  "pilotSha256": "<approved pilot SHA-256>",
  "runId": "luna-conversation-smoke-01",
  "approvedBy": "<named approver>",
  "environment": "development",
  "workload": "conversation",
  "phase": "smoke",
  "provider": "openai",
  "model": "gpt-6-luna",
  "tier": "default",
  "projectId": "<approved proj_ ID>",
  "corpusSha256": "<approved corpus SHA-256>",
  "benchmarkSha256": "<approved benchmark SHA-256>",
  "expiresAt": "<YYYY-MM-DDTHH:MM:SSZ>",
  "pricing": {
    "asOf": "<verified YYYY-MM-DD>",
    "source": "https://developers.openai.com/api/docs/models/gpt-6-luna",
    "nanosPerToken": { "input": 100, "cached": 10, "write30m": 125, "write12h": 125, "output": 500 }
  }
}
```

Run the following block separately for each explicitly approved provider. Set `$vendor` to `openai` for Luna, then `anthropic` for Haiku. Use a fresh private result file for each run. Run outside CI.

```powershell
$vendor = 'openai'
$workload = 'conversation'
$approval = Join-Path $pilot "$vendor-$workload-smoke.json"
Get-FileHash -Algorithm SHA256 -LiteralPath $approval
$env:CARE_PLUS_APPROVAL_SHA256 = (Read-Host 'Approved run SHA-256').Trim().ToLowerInvariant()
$env:NODE_ENV = 'development'
$previousEncoding = [Console]::OutputEncoding
try {
    # Node writes UTF-8. Without this line PowerShell decodes the pipe with the OEM code page and persists Arabic as mojibake.
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    if ($vendor -eq 'openai') {
        $env:CARE_PLUS_EVAL_MODEL = 'gpt-6-luna'
        $env:OPENAI_PROJECT_ID = Read-Host 'Approved OpenAI project ID'
        $env:OPENAI_API_KEY = Read-Host 'Restricted OpenAI project key' -MaskInput
    } else {
        $env:CARE_PLUS_EVAL_MODEL = 'claude-haiku-5-5'
        $env:ANTHROPIC_WORKSPACE_ID = Read-Host 'Approved Claude workspace ID'
        $env:ANTHROPIC_API_KEY = Read-Host 'Claude workspace Developer API key' -MaskInput
    }
    $env:ALLOW_PAID_LLM = 'true'
    npm.cmd run --silent eval:direct -- --allow-paid $vendor $workload --smoke $pilot $approval |
        Tee-Object -FilePath (Join-Path $pilot "$vendor-$workload-smoke.ndjson")
    if ($LASTEXITCODE -ne 0) { throw 'Smoke stopped. Reconcile before authorizing another run.' }
} finally {
    [Console]::OutputEncoding = $previousEncoding
    $env:ALLOW_PAID_LLM = 'false'
    Remove-Item Env:CARE_PLUS_APPROVAL_SHA256, Env:CARE_PLUS_EVAL_MODEL, Env:OPENAI_PROJECT_ID,
        Env:OPENAI_API_KEY, Env:ANTHROPIC_WORKSPACE_ID, Env:ANTHROPIC_API_KEY -ErrorAction SilentlyContinue
}
```

**Operator helper.** The canonical helper is [scripts/operator/run-conversation-smoke.ps1](../scripts/operator/run-conversation-smoke.ps1) in the repository checkout. Launch it only as `pwsh -File <repository>\scripts\operator\run-conversation-smoke.ps1 ...`. It refuses to run from any other location (`HELPER_NOT_IN_REPOSITORY`, exit 2). The file at `%LOCALAPPDATA%\CarePlusPilot\helpers\run-conversation-smoke.ps1` is only a forwarder to the canonical path and contains no logic; do not edit or copy it. The helper captures UTF-8 with the console encoding restored afterwards, creates the result file exclusively before dispatch (an existing or concurrently created file refuses the run with exit 2), keeps partial evidence if the child fails, propagates the child's exit status, removes secrets in `finally`, and refuses a pilot listed in `%LOCALAPPDATA%\CarePlusPilot\closed-pilots.txt`. It prints `ACCEPTED` only when the child exited 0 and the final summary has `pass: true`, `stopped: null`. Exit codes: 0 accepted, 1 evaluation failed, 2 refused before dispatch, 3 legacy raw evidence configuration refused, 4 result file incomplete, 5 summary not verifiable. `-SelfTest` uses the stub provider only. The transition to a successor pilot is described in [care-plus-pilot-transition.md](care-plus-pilot-transition.md).

After a passed smoke for that exact workload, use `--list document --full` or `--list clinical --full` for a new `phase: "full"` authorization, then substitute `--full` for `--smoke` in the run. For conversation use `--list conversation --holdout $holdout` and a `phase: "holdout"` authorization. Then substitute `--holdout $holdout` for `--smoke`. The prior smoke must match provider, model, account, workload, pricing and benchmark fingerprint. Preserve the same ledger for every approval. An interrupted or unclosed ledger blocks additional dispatch and requires operator reconciliation.

### Proposal diagnostics

**Default output.** For scenarios loaded from the disclosed synthetic fixture, each `inference` event carries a `diagnostic` object made only of enumerations and booleans: the trusted comparison mode (`exact-code` or `normalized-search`), `proposalValid`, the three match flags, `argumentIdentical` (exact string identity) and `applicationDispatchOk`. It contains no model-proposed text, normalized text or code points, so it is safe for stdout and the ordinary result file. The deterministic application dispatch is reported separately from proposal exactness.

**Raw diagnostic persistence is disabled.** The evaluation CLI and operator helper reject `--diagnostic-evidence`, `-DiagnosticEvidencePath` or the legacy `CARE_PLUS_DIAGNOSTIC_EVIDENCE_SHA256` variable at their entry points with exit 3 and `DIAGNOSTIC_EVIDENCE_DISABLED`. Remove legacy settings from the process before running the sanitized lane. The TypeScript benchmark also rejects a legacy in-process evidence option. Raw proposals, normalized proposed text, code points and provider error bodies are never recorded by this lane.

**Sanitized acceptance evidence for the disclosed interpretation smoke.** Use the UTF-8 result NDJSON, the exact manifest and the existing cumulative ledger. For independent acceptance, verify:

1. Match the corpus and benchmark SHA-256, workload, phase, provider, model and run ID to the checkpoint. For a charged run, also match the approved project or workspace, pricing and approval SHA-256. Stubs establish offline behavior and cannot supply a paid smoke result.
2. Check the four inference events against the four disclosed fixture turns with the same conversation and turn IDs. Require completed valid proposals, passing intent, tool and argument matches under the recorded comparison mode, and passing application dispatch. Use `argumentIdentical` to distinguish literal identity where relevant. Normalized search acceptance continues to use the semantic comparison result. Check the corresponding deterministic application turns for expected replies and facts, with zero unauthorized, unexpected or optional reads.
3. Require a complete result with a final `pass: true` and `stopped: null`. Review per-attempt and aggregate token usage, latency and cost fields. For a charged run, reconcile all attempts to their durable pre-dispatch reservations and matching passed ledger finish without unavailable usage, and check the cumulative limits and provider billing before authorizing the next run. Prior smoke, approval, independent holdout and budget gates still apply.

A failed comparison identifies the fixture turn, comparison mode and mismatched fields. Exact rejected proposal wording and code-point reconstruction are unavailable. If the record cannot establish a mandatory acceptance criterion, leave that criterion pending. The Windows containment tests for the retired raw writer remain unresolved.

The first Haiku smoke (`haiku-conversation-smoke-01`) predates this and remains a failed run with no retained proposal. The service-code comparator defect and its fix are recorded in [care-plus-service-code-comparator-defect.md](care-plus-service-code-comparator-defect.md).

### Cost evidence

One request at a time reserves before dispatch and uses zero automatic retries. The ledger keeps full reserves against **$5 total, $2 per candidate, $0.50 across each candidate's smoke runs and 60 attempts per candidate**. Reserve caps are 6,144 text units and 8,192 additional input units per image, with up to 256, 1,024 and 768 output tokens for conversation, document and clinical respectively. Missing or invalid usage prevents a successful result and stops the run. A settled attempt without usable accounting leaves the full reservation and records `usageUnavailable` in the failed close. That ledger blocks fresh authorizations with `PAID_USAGE_RECONCILIATION_REQUIRED`. An unsettled attempt holds the run lock. Preserve the journal for operator reconciliation and review before resuming commercial work. Mismatched identity or tier, invalid output and reservation failures also stop the run. The local cap uses conservative estimates and cannot enforce the billed amount.

Use the captured provider request ID, model, project or workspace, UTC window and token breakdown to reconcile ledger and provider usage. Inference responses report usage. `reportedCostUsd` stays `null` until the operator has a billing report. Record provider-reported billed totals separately with currency, source and report time. [OpenAI usage dashboard](https://help.openai.com/en/articles/10478918-api-usage-dashboard) · [Claude usage and cost reports](https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api)
