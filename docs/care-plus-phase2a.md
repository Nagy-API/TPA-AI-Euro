# Care+ Phase 2A member and policy intelligence

Phase 2A uses the existing authorized `GET /api/AiGateway/{memberToken}/context`. The Core Phase 2 integration contract and OpenAPI v1.0 define the fields and release rules. The [sanitized v1 fixture](../tests/fixtures/core-phase2a-context.v1.json) contains fictional policy values.

## Contract mapping

| Request | Core source | Member-facing behavior |
| --- | --- | --- |
| Individual annual limit | `individualAnnualLimit` | Annual individual limit in EGP. |
| Individual remaining balance | `individualRemainingAmount` | Current ledger balance in EGP for the annual policy period. |
| Policy tier, policy number and network | `tierName`, `policyNumber`, `networkName` | The requested display field from the current verified member context. |
| Status | `status` | Membership status. Policy-validity questions point to policy details in the member portal. |
| Default co-pay | `defaultCopayPercent` | Policy default percentage. Service coverage displays the service's `copayPercent`. |
| Category sub-limit | `subLimits[]` with `category`, `subLimitAmount`, `usedAmount`, `remainingAmount`, `isExcluded` | The requested amount for the named category, or all three amounts on a details request. Explicit exclusion takes precedence. A covered row with zero remaining reports exhaustion. |
| Policy exclusions | `policyExclusions` | Exclusion labels returned by Core. An explicit empty array means the policy has no listed exclusions. |
| Service read and category estimate | `categorySubLimitRemainingAmount` on `GET services/coverage`, `subLimitRemainingBefore` on `POST check-coverage` | A nullable amount with the same meaning at each endpoint. Null means there is no separate category cap. A number is displayed in EGP, including zero. |

On a context read, null or missing data gives an unavailable answer. An empty `subLimits` array reports that the tier has no configured category-specific sub-limits. If the array has entries and omits the requested category, the answer says there is no sub-limit information listed for that category. Individual and category balances are displayed separately. The app draws coverage conclusions only from explicit Core results.

The [gateway adapter](../src/infrastructure/core-gateway.ts) verifies the AIS token echo, tenant and UTC expiry through the existing fenced read and returns the requested typed projection. The [Core conversation](../src/core-coverage-conversation.ts) checks the local session again before releasing the answer. Rendering uses local text templates. The existing HTTP `/v1/member/context` response remains balance-only. Explicit member questions preserve an active service or pending list without extending its lifetime. An unqualified balance question follows the active service or pending list when present.

Claims, pre-approvals and provider browsing get section guidance for the app or member portal with zero Core calls. Phase 2A matches bounded English and Arabic questions. The included fixture verifies mapping and behavior without connecting to Core.

## Local verification

Run from the repository root. The strict TypeScript check uses the cached compiler and Node declarations in this checkout.

```powershell
$env:TZ = 'Africa/Cairo'
$env:ALLOW_PAID_LLM = 'false'
node --experimental-strip-types --test tests/core-auth-response.test.ts tests/core-gateway.test.ts
npm test
$typeRoot = Get-ChildItem -Path ./node_modules/.cache/web-demo-typecheck/_npx/*/node_modules -Directory |
    Where-Object { Test-Path (Join-Path $_.FullName 'typescript/lib/tsc.js') } |
    Select-Object -First 1
$files = rg --files src scripts tests -g '*.ts'
node (Join-Path $typeRoot.FullName 'typescript/lib/tsc.js') --noEmit --strict --target ES2024 --module NodeNext --allowImportingTsExtensions --types node --typeRoots (Join-Path $typeRoot.FullName '@types') $files
npm run docs:check
git diff --check
```

The local fixture browser used the ordinary Web entry point and an injected fictional transport. It exercised OTP, bilingual policy answers, mobile choices, keyboard selection, active-service follow-ups, portal guidance and logout at 390×640, 768×900 and 1440×900.

## Operator acceptance record

The operator completed the live synthetic Web journey on `24b3effea231eae21ed02ea4cd451e790eb9b64d`. All 15 conversational checks returned expected results matching the supplied contract examples. The checks covered annual limit, remaining balance, tier, policy number, network, member status, default co-pay, dental and optical sub-limits, exclusions and portal navigation. Logout succeeded and returned the UI to the identification form.

OTP succeeded after an initial `CORE_TIMEOUT` at 5006 ms with no upstream HTTP status. This is a reliability observation from one attempt. Its cause and reproducibility are unestablished. This run leaves independent fresh Core comparison, live exhausted-balance testing and a new upstream revocation replay unverified.

## Consolidated live acceptance runbook

Use the authorized synthetic environment. Have the Core operator prepare a redacted expectation sheet covering each field above and a configured, exhausted and excluded category. Use separately verified fictional accounts if one policy cannot exhibit all cases. Retain only the environment/build identifier, UTC timestamp, operation, status and match outcome in the acceptance record.

### 1. Check the checkout and protected subject mapping

```powershell
git status --short --branch
git rev-parse HEAD
node --version
```

Use the Phase 2A head shown in [Draft PR #27](https://github.com/Nagy-API/TPA-AI-Euro/pull/27) on `codex/care-plus-core-gateway`, with Node 22.16.0 or later. Run from the same normal Windows account and shell used for the previous live test. Check for the existing DPAPI-protected handoff by filename. An agent sandbox may redirect `%LOCALAPPDATA%` away from this profile.

```powershell
Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'TPACarePlus\member-a-subject.clixml') -PathType Leaf
```

If this returns `True`, proceed to startup using the existing mapping. If it returns `False` in the operator's own shell, or the startup helper cannot open the mapping, locate the previously approved verifier in the operator's files. Run it with recording and transcription off. The following command assumes its previous Downloads location.

```powershell
pwsh -NoProfile -File "$env:USERPROFILE\Downloads\Verify-TpaCoreGateway.ps1" -FocusMemberA
```

Enter the approved synthetic environment details in the verifier's secure prompts. Leave the optional claim prompt blank. Expect `sessionRelease: confirmed` and `subjectIdMetadata.protectedExport: true`. The startup helper reads the resulting DPAPI-protected mapping.

### 2. Start and verify the member

Use the approved HTTPS origin when available.

```powershell
pwsh -NoProfile -File .\scripts\start-core-synthetic.ps1 -MemberAFromVerifier -OperatorOtpPreview -Port 3101
```

The approved isolated synthetic LAN has a manual HTTP mode.

```powershell
pwsh -NoProfile -File .\scripts\start-core-synthetic.ps1 -MemberAFromVerifier -AllowLanHttp -OperatorOtpPreview -Port 3101
```

Enter the startup helper inputs in order.

1. Verifier-approved synthetic card number from the previous operator session.
2. Registered synthetic mobile for that same approved account.
3. Expected tenant from the existing verified operator notes.
4. Approved Core origin from the previous synthetic environment configuration.
5. Dedicated AiOrchestrator username from the existing approved credential store.
6. Matching password from that same credential store.

The script reads the subject from the protected mapping before these prompts. Enter values only in the script and in the loopback Web form where required.

```powershell
Start-Process 'http://127.0.0.1:3101/demo'
```

Enter the same synthetic card, the same mobile, then the six-digit OTP from the approved operator preview. Expect the chat to open after verification. Repeat separately for other authorized fixtures when needed. If port `3101` is occupied, use `-Port 3102` and open `http://127.0.0.1:3102/demo`.

### 3. Compare responses with Core

| Enter in the Web chat | Expected result |
| --- | --- |
| `What is my individual annual limit?` then `متبقي كام في رصيدي الفردي؟` | Separate annual limit and remaining ledger balance in EGP. The balance refers to the annual policy period. |
| `What is my policy tier?`, `رقم وثيقتي إيه؟`, `What is my medical network?` | One field per response, matching the expectation sheet. |
| `حالة عضويتي إيه؟` then `Is my policy active?` | Membership status, then policy-validity guidance. |
| `What is my default co-pay?` | Policy default, distinct from the service co-pay field. |
| One continuity spot check: `Is MRI covered?`, `What is my individual annual limit?`, then select a displayed option and ask `وطب نسبة التحمل كام؟` | The same choices remain selectable after the annual-limit question. The follow-up reads the selected service. Use one known ambiguous service if MRI has a single match. |
| `Show me sub-limit details for dental`, `المتبقي من الحد الفرعي للأسنان كام؟` | The first shows limit, used amount and remaining in EGP. The second shows the remaining amount. Use a configured category from the expectation sheet. |
| `What's left of my optical sub-limit?`, `Is cosmetic excluded from my policy?` | For the matching synthetic rows, exhaustion yields zero EGP and explicit exclusion yields exclusion wording. Substitute the operator's category labels if needed. |
| `What is my radiology sub-limit?`, `What is my aquatic therapy sub-limit?` | A known category absent from a populated array reports no information for the category. An unknown category is clarified locally. If the operator supplies empty and null variants, confirm no configured sub-limits and unavailable, respectively. |
| `What are my policy exclusions?`, `Show all my claims`, `عايز قائمة الموافقات المسبقة`, `Provider directory` | Exclusions match Core. The last three point to the relevant portal sections. |

Have the operator confirm a fresh context read for each focused member question, zero Core calls for guidance and unknown categories, and an exact-code read for service follow-ups. If the expectation sheet lacks a required live case, record that case as pending and keep the offline fixture result available as a separate check.

### 4. Logout and record release

Click **تسجيل الخروج** and expect the identification form to return and the chat transcript to clear. If logout reports an unconfirmed result, use the Web retry and verify release through the usual operator process. Close the tab and stop the Web process with `Ctrl+C`. Retain the sanitized acceptance record and leave the existing protected mapping in place. The previous coverage and upstream revocation acceptance records apply to those paths. [Existing upstream revocation acceptance](care-plus-core-contract-review.md#independent-upstream-acceptance-on-6-december-2026)

## Optional capabilities and orchestration

The next milestone is Conversational AI orchestration for the accepted member policy and service flows. The existing OpenAPI supports two separate optional reads. [Capability configuration, acceptance and transition](care-plus-optional-reads.md)
