# V0.6 commercial diagnostic activation

**Status:** Prepared for approval. The permitted run is one comparison against the disclosed synthetic Care+ corpus on the reviewed PR #22 candidate. The final candidate commit and model-processing approval must be recorded before execution. The disclosed comparison is separate from independent acceptance and the unresolved SRS error target.

## Approval checklist

- **Code and data.** Confirm the approved candidate commit or exact release checkpoint, verify the offline test evidence and approve the synthetic [Care+ corpus](../evals/v06-care-plus-bilingual.json) with LF-normalized SHA-256 `284b5d3baf403ed6b62744a1e549370476788f7149782514080bb6e218df4f74`. Interpretation and grounding include fictional utterances and approved synthetic context labels. Composition uses block IDs and labels. Keep both outputs and operator records in the approved internal location. The commercial invocation takes the named disclosed corpus.
- **Project.** The authorized project owner records the exact non-production OpenAI project and organization, confirms model access, and provisions a project-scoped credential through the approved secret mechanism. Limit access to the Responses operation and allow `gpt-6.2-sol` where project controls permit. Reject use of a shared or production project. Record a run operator and a project owner with authority to cut off access. Set alerts and confirm platform-side hard enforcement and remaining headroom where available. Alerts alone allow traffic to continue, and enforced budgets can have metering delay. [OpenAI project settings](https://help.openai.com/en/articles/9186755-managing-your-work-in-platform-with-projects)
- **Configuration.** Exact model ID `gpt-6.2-sol`, Responses Standard (`service_tier: "default"`), reasoning effort `medium`, foreground strict JSON, `store:false`, background and streaming off, no provider-side tools. The run uses a clean PowerShell process outside CI and production. Confirm the standard API endpoint, accepted location/retention settings and applicable restrictions with the responsible team. With `store:false`, standard abuse-monitoring retention may still apply unless approved controls cover the project and endpoint. [Model configuration and rates](https://developers.openai.com/api/docs/models/gpt-6.2-sol) · [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data)
- **Spending.** Authorize a single runner process, at most **102 outbound attempts** and **USD 5 estimated process cap**. The adapter reserves estimated input at up to 6,144 tokens and output at up to 1,024 tokens per request. The turn inference limit is 20 seconds and the run deadline is 30 minutes. Confirm current Standard rates and project billing assumptions before enabling the process. [Adapter limits](../src/openai-responses-provider.ts)

| Standard short-context token category | USD per million tokens |
| --- | ---: |
| Input | 2.00 |
| Cached input | 0.10 |
| 30-minute cache write | 2.50 |
| 12-hour cache write | 5.00 |
| Output, including reasoning counted in output | 10.00 |

Public rates checked 29 November 2026. At the quoted standard rates the nominal maximum reservation for 102 requests at the token caps and worst assumed cache-write rate is **USD 4.17792**. The USD 5 runner guard uses local estimates and reservations. Reported overruns stop subsequent requests. Provider charges on a cancelled request, regional or nonstandard pricing and unrelated project traffic can affect the bill. Reconcile final usage with the project owner. [OpenAI Standard pricing](https://developers.openai.com/api/docs/pricing)

## Authorized command

The operator verifies the allowed commit and project, then securely injects `OPENAI_API_KEY` into this dedicated process environment using the approved mechanism. The process should contain only necessary system variables and the approved evaluation settings. Start from the repository root, record the exit status and keep the JSONL result in the approved private location.

```powershell
node --experimental-strip-types scripts/evaluate-v06-conversation.ts --list --corpus care-plus

$env:OPENAI_EVAL_MANIFEST_SHA256 = '284b5d3baf403ed6b62744a1e549370476788f7149782514080bb6e218df4f74'
$env:ALLOW_PAID_LLM = 'true'
try {
    node --experimental-strip-types scripts/evaluate-v06-conversation.ts --provider openai --allow-paid --corpus care-plus
    $openAiExit = $LASTEXITCODE
} finally {
    $env:ALLOW_PAID_LLM = 'false'
    Remove-Item Env:OPENAI_EVAL_MANIFEST_SHA256, Env:OPENAI_API_KEY -ErrorAction SilentlyContinue
}
```

## Stop and report

Stop on an automatic smoke, scope, dispatch, fact, budget or deadline guard, an unexpected request destination, or anything outside the approved scope. Press Ctrl+C to stop the process. Close the dedicated shell if needed and verify the process has exited. The project owner can disable the evaluation credential or model access to stop further project requests and review usage for in-flight charges. Preserve the partial results without an automatic retry. The operator should flag unattempted opportunities and the actual termination reason.

Report actual numeric and approval checks, script checks, separately reviewed semantic language quality, attempted versus planned denominators, model proposal mistakes, actual unauthorized or unexpected dispatches, fallbacks, latency and estimated versus billed usage. Compare the observed disclosed Ollama baseline without attributing differences to model quality alone when transport and token settings differ. Use separate authority and a separately sealed corpus for independent acceptance.
