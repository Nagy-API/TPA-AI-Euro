# Care+ pilot transition: `care-plus-haiku-01` to a successor

**Status:** proposal for operator approval. Nothing here has been executed. No successor pilot, ledger or closed-pilot list exists, and no historical file was changed.

## Why a successor is needed

The ledger header is bound to the SHA-256 of `pilot.json`, so the limits of an existing ledger cannot change. The benchmark fingerprint has also changed (comparator fix, diagnostics, evidence sink), so the original approval is no longer valid and any further run needs a new approval. The original ledger is closed and cleanly accounted, which means the transition can be additive.

## Historical record to preserve (read-only)

| Item | Value |
| --- | --- |
| Pilot directory | `%LOCALAPPDATA%\CarePlusPilot\care-plus-haiku-01` |
| `pilot.json` SHA-256 | `7b528dab74724bd6b1bcb132c067d421e49f2a20f888d250b87a446e2280ce9a` |
| `ledger.ndjson` SHA-256 (654 bytes) | `6cd47e653ad529f9d1b7adaa4e54ea9e464f9421bd8d2897f19628ad0512ed57` |
| Approval SHA-256 | `81e1741286b7f859082253a2bb6daf9491758f0edb12007430e484f6e0d11360` |
| Failed result SHA-256 (7172 bytes) | `1da05a7940be954d028ceb2bb72ee027bcf6d4d57133069082b40da7ac25432a` |
| Run | `haiku-conversation-smoke-01`, phase `smoke`, `claude-haiku-5-5`, closed with `passed:false` and no `usageUnavailable` |
| Benchmark fingerprint of that run | `5aadbbb91c9d66cb7e449a750106b9db1f3266834eef6d06b42d07e62f6840f3` |
| Attempts consumed | 3 (a fourth turn was never dispatched) |
| Reserved | 481,600 + 492,200 + 479,200 = **1,453,000 nanodollars = $0.001453** |
| Estimated cost from usage | 256,000 nanodollars = **$0.000256** (2,065 input, 99 output tokens) |
| Provider billing | not yet reconciled (operator step) |

Everything above stays where it is. The run remains classified as failed. The result file contains the CP437 mojibake described in the diagnostic notes and is kept as is.

## Two different limits

| Limit | Meaning | Value |
| --- | --- | --- |
| Original ledger `smokeAttempts` | Smoke allowance inside `care-plus-haiku-01` only | 8 (3 used, 5 unused) |
| Cumulative smoke ceiling | Maximum smoke attempts for this candidate across every benchmark revision and ledger | 12, the maximum the code accepts (`MAX.smokeAttempts`) |

The successor starts a new ledger at zero, so the carried-forward consumption is subtracted from its limits. Only that subtraction keeps the cumulative total at 12 attempts. Using the original 5 unused attempts would not reach the planned four conversation, two document and two clinical smoke attempts (8), which is why the cumulative ceiling is proposed.

## Proposed successor `pilot.json` (not created)

Use a new `pilotId`, a new directory and the same `$2` workspace spend limit. The existing parser ignores unknown fields, and the file hash is what the operator approves, so the carry-forward record is bound by the pilot approval without any code change.

```json
{
  "version": 1,
  "pilotId": "care-plus-haiku-02",
  "ledgerDirectory": "<canonical absolute directory of the successor>",
  "limits": { "totalUsd": 1.998, "candidateUsd": 1.998, "smokeUsd": 0.048, "candidateAttempts": 27, "smokeAttempts": 9 },
  "carriedForward": {
    "predecessorPilotId": "care-plus-haiku-01",
    "predecessorPilotSha256": "7b528dab74724bd6b1bcb132c067d421e49f2a20f888d250b87a446e2280ce9a",
    "predecessorLedgerSha256": "6cd47e653ad529f9d1b7adaa4e54ea9e464f9421bd8d2897f19628ad0512ed57",
    "predecessorApprovalSha256": "81e1741286b7f859082253a2bb6daf9491758f0edb12007430e484f6e0d11360",
    "predecessorResultSha256": "1da05a7940be954d028ceb2bb72ee027bcf6d4d57133069082b40da7ac25432a",
    "runId": "haiku-conversation-smoke-01",
    "attempts": 3,
    "reservedNanodollars": 1453000,
    "estimatedNanodollars": 256000,
    "outcome": "failed",
    "providerBillingReconciled": "<operator fills: amount, currency, source, time>"
  }
}
```

Arithmetic: total and candidate USD are `2 - 0.001453` rounded down to `1.998`; smoke USD is `0.05 - 0.001453` rounded down to `0.048`; candidate attempts `30 - 3 = 27`; smoke attempts `12 - 3 = 9`. The limits stay inside the code maxima (5 / 2 / 0.50 / 60 / 12). The workspace spend limit at the provider remains the only enforcement that is independent of these local files.

Approve the successor `pilot.json` hash, then initialize its ledger once, exactly as in the existing procedure. Do not copy any ledger line from the original.

## Preventing accidental spending through the original pilot

Apply in this order after the successor is initialized. None of them edits or moves a historical file.

1. **Closed-pilot list.** Append the original `pilot.json` SHA-256 to `%LOCALAPPDATA%\CarePlusPilot\closed-pilots.txt`. The operator helper `scripts/operator/run-conversation-smoke.ps1` refuses a listed pilot (exit 2, `PILOT_CLOSED`) before any prompt, file or dispatch.
2. **Fingerprint binding.** Every approval for the earlier fingerprints is rejected (`INVALID_RUN_APPROVAL`, covered by a regression test). A new approval for the original pilot would have to be generated deliberately, so retire `new-haiku-approval.ps1` in that directory and generate approvals only from a successor-aware generator.
3. **Write-protect the original ledger (reversible).** Deny append on `ledger.ndjson` and `pilot.json` to the operator account, for example `icacls "<file>" /deny "%USERNAME%:(W,AD)"`. A write then fails closed before dispatch (`PAID_RESERVATION_FAILED`). Verify the denial with a read-only listing of the ACL, and remove it with `/remove:d` only if the operator reopens the pilot.
4. **Credentials.** Revoke the workspace key used for the first run and create a new one for the successor. This is the control that stops a stale shell or script from spending.
5. **Provider-side cap.** Keep the workspace monthly limit at `$2`. It bounds the sum of both pilots whatever the local files say.
6. **Archive.** Keep a read-only copy of the original directory with the hashes above, outside the repository.

## Activation checklist (all require explicit operator approval)

1. Reconcile provider billing for the three requests and record the figure in `carriedForward`.
2. Review the independent acceptance of the current patch and its fingerprints.
3. Create the successor directory, write and hash `pilot.json`, approve the hash, and initialize the ledger.
4. Apply controls 1 to 4 above.
5. Create a new approval for the sanitized benchmark fingerprint with a new `runId`. Use the helper and retain the sanitized acceptance evidence for the smoke. [Proposal diagnostics and acceptance evidence](direct-model-benchmark.md#proposal-diagnostics)

## Limits of this approach

- The cumulative ceiling is enforced by the carry-forward subtraction and the operator's discipline, not by code. If the project wants the ledger to read `carriedForward` itself, that is a separate reviewed change to the paid-control path and is deliberately not proposed here.
- Local caps use conservative estimates and cannot enforce billed amounts. Provider reconciliation remains required.
