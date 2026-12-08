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
| Conversation | 4 bilingual turns in smoke. 30 disclosed turns offline, with a separate reviewed holdout for paid expansion. | Intent, proposed tool and arguments, independent authorized dispatch and reply facts, denials, clarification and reply script | Blinded human review of Arabic and Egyptian comprehension and dialect remains pending. The model proposes actions in shadow mode. The application writes the replies. |
| Documents | 2 printed PNGs in smoke. 8 fixed single-page PNGs in the disclosed expansion. | Model transcript through the existing scanner. Exact field states and values, omissions, unsupported values and injection quarantine. | Small authored set. Add independent scans covering handwriting, low-quality Arabic, layout variation and multipage input before ranking extraction quality. |
| Clinical | 2 reviewed synthetic cases in smoke. Disclosed expansion also includes a quarantined input that issues zero requests. | Exact evidence citations and quotes, unsupported or duplicate claims, omissions, conflicts and missing-field reporting | Structured evidence drafts for review. Free-form synthesis, clinician usability and clinical decisions are outside this comparison. Add independent conflict and missing-evidence cases. |

The document lane verifies the PNG digest and strips metadata through the scanner. The clinical lane derives inputs from the existing synthetic human-review workflow and uses opaque evidence IDs. Results are scored in the evaluator and have no write path to the application. The sealed conversation set remains private and requires independent reviewer sign-off. [Conversation methodology](care-plus-benchmark-v1.md#methodology-and-reporting) · [Document scoring](../scripts/evaluate-document-scanner.ts) · [Clinical evaluation](../scripts/direct-model-workloads.ts)

Human reviewers should blind vendor labels and pair the same case IDs. For conversation, score intended action, clarification usefulness and Egyptian dialect understanding on a 0–2 scale and record the reason. Review language quality of the deterministic application reply separately. For document and clinical review, verify each unsupported value or omission against the synthetic source. Keep all three scorecards separate.

## Offline replay

```powershell
foreach ($vendor in 'openai','anthropic') {
    foreach ($workload in 'conversation','document','clinical') {
        npm.cmd run --silent eval:direct -- --stub $vendor $workload --full
        if ($LASTEXITCODE -ne 0) { throw "Failed $vendor / $workload" }
    }
}
```

Both mocked wires passed **30/30 conversation turns**, **57/57 document field checks** and **8/8 clinical evidence checks**. The clinical injection case dispatched zero inferences. The conversation lane dispatched zero unauthorized, unexpected or optional Core calls. Scripted results verify contracts and scoring. Real-model behavior and real API access remain unverified.

## Account preparation

1. Use an existing organization with approved API access. For Luna, the owner selects an isolated non-production OpenAI project, verifies the exact model is enabled, and prepares a restricted project key for Responses. Record the project `proj_…` ID. Configure an enforced spend limit where available and confirm the owner can revoke the key. [OpenAI project and key settings](https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform)
2. For Haiku, the owner selects an isolated non-production Claude workspace and uses a workspace-scoped Developer API key with Messages access. Record the `wrkspc_…` ID, set the available spend and rate limits for that workspace, and confirm revocation access. The runner supplies and checks the approved workspace header. [Claude workspaces](https://platform.claude.com/docs/en/manage-claude/workspaces) · [Developer keys](https://platform.claude.com/docs/en/manage-claude/api-keys) · [Workspace limits](https://platform.claude.com/docs/en/api/rate-limits)
3. Approve synthetic data handling, processing location, exact model and rate assumptions for each account before allowing requests. OpenAI uses `store:false`. Confirm both providers' applicable retention controls. Keep keys in the approved secret store and enter them only into the dedicated shell when authorized. [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data) · [Claude structured output data handling](https://platform.claude.com/docs/en/build-with-claude/structured-outputs#data-handling)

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
try {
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
    $env:ALLOW_PAID_LLM = 'false'
    Remove-Item Env:CARE_PLUS_APPROVAL_SHA256, Env:CARE_PLUS_EVAL_MODEL, Env:OPENAI_PROJECT_ID,
        Env:OPENAI_API_KEY, Env:ANTHROPIC_WORKSPACE_ID, Env:ANTHROPIC_API_KEY -ErrorAction SilentlyContinue
}
```

After a passed smoke for that exact workload, use `--list document --full` or `--list clinical --full` for a new `phase: "full"` authorization, then substitute `--full` for `--smoke` in the run. For conversation use `--list conversation --holdout $holdout` and a `phase: "holdout"` authorization. Then substitute `--holdout $holdout` for `--smoke`. The prior smoke must match provider, model, account, workload, pricing and benchmark fingerprint. Preserve the same ledger for every approval. An interrupted or unclosed ledger blocks additional dispatch and requires operator reconciliation.

### Cost evidence

One request at a time reserves before dispatch and uses zero automatic retries. The ledger keeps full reserves against **$5 total, $2 per candidate, $0.50 across each candidate's smoke runs and 60 attempts per candidate**. Reserve caps are 6,144 text units and 8,192 additional input units per image, with up to 256, 1,024 and 768 output tokens for conversation, document and clinical respectively. Missing usage, mismatched identity or tier, invalid output, or reservation failures stop a paid run. The local cap is based on conservative estimates and cannot enforce the billed amount.

Use the captured provider request ID, model, project or workspace, UTC window and token breakdown to reconcile ledger and provider usage. Inference responses report usage. `reportedCostUsd` stays `null` until the operator has a billing report. Record provider-reported billed totals separately with currency, source and report time. [OpenAI usage dashboard](https://help.openai.com/en/articles/10478918-api-usage-dashboard) · [Claude usage and cost reports](https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api)
