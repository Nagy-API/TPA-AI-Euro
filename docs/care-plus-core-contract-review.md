# Care+ Core authentication and synthetic LAN runbook

This update is layered on [Draft PR #27](https://github.com/Nagy-API/TPA-AI-Euro/pull/27). The earlier independent Core verification reported 55 passes, five tier-label discrepancies and four skipped checks. That report covered staff login, OTP for three designated members, AIS issuance, tenant and token matching, JWT enforcement, static QR rejection and revocation. The focused Member A handoff and integrated Web acceptance require their own evidence.

## Runtime contract and access boundary

- `subjectId` is a string. Provision the exact subject and tenant for each designated card from the verifier's trusted mapping. Successful `Member` OTP verification requires both values to match.
- The app requests a five-minute AIS grant within Core's 5–120-minute range. AIS issuance must return the provisioned tenant. Before returning context or dispatching either service lookup or category estimation, Node compares the AIS context tenant, token echo and session expiry with the expected tenant and issued AIS grant. The earliest of local, AIS and context expiry bounds release of protected data. The application discards the context preflight's balance for coverage requests.
- Tier labels such as `Gold (Class A)` and `Silver (Class B)` are display fields. Authorization uses the bound subject, expected tenant and AIS verification; it never reads tier labels.
- The browser receives a challenge ID and then an opaque local bearer. Staff and member JWTs, AIS tokens and raw OTP previews stay out of browser responses, chat and logs. Local sessions expire at the earlier of the member credential expiry returned by Core or 15 minutes. Logout closes local access and revokes AIS. If Core revocation fails, the browser offers a retry for up to 60 seconds, capped by the local expiry.
- If the AIS issuance response is lost, the app blocks reissuing from that local session and reports upstream cleanup as unconfirmed. Confirm release or expiry with Core before reusing the account.
- Core currently trusts the AiOrchestrator service when issuing an AIS token for a verified card. Production remains disabled pending verified Member JWT delegation and approved transport. The offline mock remains the default. Errors in Core mode do not substitute fixture results.

## Core context expiry serialization defect

Live synthetic Core returned HTTP 200 with seven fractional digits and a `Z` suffix for AIS issuance (`expiresAtUtc`). The context response (`sessionExpiresAtUtc`) returned seven fractional digits without a zone suffix, although Swagger describes both fields as `string` with `date-time` format. The sanitized diagnostic confirmed the token and tenant echoes matched and the expiry difference was zero milliseconds when interpreted as UTC. The strict UTC decoder rejected the context before dispatching coverage reads.

The current sandbox returned explicit UTC during two live replays, including the browser run with strict parsing enabled. The timezone-free compatibility path is retired. AIS issuance expiry remains the upper bound.

## Live service coverage resolution

The 5 December 2026 synthetic replay observed the direct Core responses consumed by the Web app. OTP and context returned 200. The live context expiry ended in `Z`, and member verification succeeded with the null-tenant workaround disabled. The live OpenAPI 3.0.1 document defines typed 200 responses for staff login, OTP request and OTP verification. Service coverage still documents a member-token path, optional `query`, `category` and `providerCode` parameters, and nullable `matchedServices` with service code, label and policy facts. The contract does not specify a canonical result for a common alias.

| Chat input | Core query | Core HTTP | Distinct service codes | Exact code or name | Browser outcome |
| --- | --- | --- | --- | --- | --- |
| `MRI` | `MRI` | 200 | 3 | 0 | 3 choices |
| `CBC` | `CBC` | 200 | 4 | 0 | 4 choices for the same query sent by `Is CBC covered?` |
| هل الرنين المغناطيسي مغطى؟ | الرنين المغناطيسي | 200 | 3 | 0 | 3 choices |
| هل تحليل صورة الدم الكاملة مغطى؟ | تحليل صورة الدم الكاملة | 200 | 4 | 0 | 4 choices |
| Is MRI covered? | `MRI` | 200 | 3 | 0 | 3 choices |

Core may legitimately return several distinct services. The gateway projects only validated `serviceName` and `serviceCode` for a list of up to six options in Core's order. A `SERVICE_CHOICES` response includes `choices.id`, `choices.expiresAt` in epoch milliseconds, `choices.services` and `choices.hasMore`. A Web click posts its one-based position as a string in `message` plus `choiceSetId`. Typed selections use `message` alone and support numbers, ordinal replies, and a unique matching displayed name or code. The list is held on the server for up to two minutes and bound to the verified session. Expiry, logout, selection, and a new topic invalidate the list.

Selection and benefit follow-ups re-read Core by exact service code. The gateway accepts a single case-insensitive code match and validates the selected coverage DTO. Duplicate exact codes stay unresolved. An empty search returns `SERVICE_NOT_FOUND`.

The recovered Chrome record used the authorized OTP form and recorded bilingual choices and successful selections. The earlier wire record showed explicit UTC and a matching member tenant. Those compatibility settings remain retired. Fresh read-only Swagger inspection confirmed typed 200 responses for staff login and both member OTP operations. The shared auth DTO still marks `tenantCode` nullable, so the application requires a non-null matching tenant specifically for members.

The resumed checkpoint independently passed fixture browser acceptance at 390×640, 768×900 and 1440×900. The fixture verifies the rendered interaction. Automatic approval review rejected programmatic LAN startup because it would send credentials, OTPs, AIS tokens and coverage data over plaintext HTTP. The sandbox has no HTTPS endpoint. The operator subsequently completed the manual run below.

## Operator acceptance on 5 December 2026

Nagy reported successful member authentication and OTP against Draft PR #27 checkpoint `96f874b`. The Core search and member context requests returned HTTP 200. Chat context switched from MRI to CBC, and the browser reported successful logout.

The browser offered three MRI choices and four CBC choices.

Deferred observations from this run: broad catalog searches include unrelated rows alongside specific MRI and CBC matches, follow-up replies repeat the full coverage summary instead of answering the requested field, and Swagger was unavailable during the run. Earlier successful Swagger observations were from separate runs.

The Web route awaits the gateway before returning logout success. For a known AIS grant that is still active, the gateway revokes the same token and requires Core HTTP 200, a matching token echo, `isRevoked: true` and a valid UTC `revokedAtUtc`. Local access is invalidated first. The gateway can complete locally when no AIS was issued or when the grant already expired. Two older app diagnostics recorded Web logout 200 and local bearer rejection with 401. Neither diagnostic replayed the AIS grant directly against Core.

**Browser evidence:** The operator accepted the live synthetic Web coverage journey. Seven targeted offline tests also covered cancellation, revoke dispatch, retry and exact-code Web logout.

## Independent upstream acceptance on 6 December 2026

The .NET engineer reported a separate synthetic Core session with AIS issuance HTTP 200, active context HTTP 200 and revocation HTTP 200 with `isRevoked: true`. Replaying the same revoked AIS before its original expiry returned HTTP 401 with the reason “AI session token has been revoked.”

Together, the 5 December browser journey and 6 December upstream check meet synthetic integration acceptance for coverage and AIS revocation. The upstream check did not replay the browser session. Live acceptance of the [new member tools](care-plus-core-tools.md#live-acceptance-for-member-tools) and the production gates remain open.

## Manual live acceptance

### 1. Confirm the approved mapping and start the service

Use the same Windows account as the focused verifier. Reuse the approved DPAPI handoff at `%LOCALAPPDATA%\TPACarePlus\member-a-subject.clixml`. If it is missing or Core has replaced the mapping, run `pwsh -NoProfile -File "$env:USERPROFILE\Downloads\Verify-TpaCoreGateway.ps1" -FocusMemberA` with the Core team's verifier. Leave the optional claim prompt blank and require `sessionRelease: confirmed` and `subjectIdMetadata.protectedExport: true`.

From the repository root, open an interactive PowerShell 7.5+ session on the authorized development LAN. Use the script's secure prompts for the designated card, registered mobile, expected tenant, approved origin and dedicated service credentials. `-AllowLanHttp` is for the approved isolated synthetic LAN. `-OperatorOtpPreview` enables the authorized local no-SMS flow. Keep transcription and recording off. The script injects configuration into the Node process environment and restores the shell environment when Node exits.

```powershell
pwsh -NoProfile -File .\scripts\start-core-synthetic.ps1 -MemberAFromVerifier -AllowLanHttp -OperatorOtpPreview -Port 3101
```

Use `3102` if `3101` is occupied and use the selected port throughout. Open `/demo` on `127.0.0.1`. Enter the approved synthetic member details, submit the form and enter the six-digit preview from the short-lived Windows dialog. Keep screenshots and request exports off during authentication. The chat should open only after OTP verification.

### 2. Exercise the verified chat

1. Ask `Is MRI covered?`, `هل الرنين المغناطيسي مغطى؟`, `Is CBC covered?` and `هل تحليل صورة الدم الكاملة مغطى؟`. Expect 3 MRI and 4 CBC options with distinct names/codes from the sandbox catalog. Compare with Core if its catalog has changed. Resize to 390×640, 768×900 and 1440×900. Check the first option and prompt are visible and the transcript scrolls to later options without horizontal overflow.
2. Select one by click, one by `الخيار رقم ٢` and one by typing a unique displayed name. After a selection, ask `وطب نسبة التحمل كام؟` and `هل لازم موافقة مسبقة؟`. Compare with the Core result for the chosen code. Ask the Core operator to confirm a fresh read by exact code for each selection and follow-up, with the expected tenant, explicit UTC expiry and intended tier. Use only sanitized results.
3. Ask about a known unlisted service and expect `SERVICE_NOT_FOUND`. Ask `MRI or CBC` and expect `CLARIFICATION_NEEDED`. Open a new list, wait at least 121 seconds, and submit `option 1` while the member session is still valid. Expect `SERVICE_SELECTION_EXPIRED`. The Core operator should see no protected lookup for a stale choice. To repeat the cross-session regression live, use a second separately verified authorized session on the same server, submit the old list ID from the first session with the second session's bearer, and expect `SERVICE_SELECTION_EXPIRED` with zero lookups. The focused fixture suite covers this when a second live session is unavailable.

### 3. Confirm logout and release

1. Before logout, locate the local Authorization header from an authenticated `/v1/chat` request in the private browser Network panel. Keep it in memory. Clear the clipboard if used. If checking the separate estimator, compare the individual balance from `/v1/member/context` before and after `POST /v1/member/coverage-estimate` with a category and explicit cost. The operation should leave the balance unchanged.
2. Click logout and verify the UI returns to identification and the local logout request succeeds. Immediately replay the local bearer against `GET /v1/member/context` and `POST /v1/chat`. Both must return 401 `VERIFICATION_REQUIRED`. Enter the same loopback port you selected during startup and the token portion of the local header. The snippet prints only status codes.

   ```powershell
   $port = Read-Host 'Loopback port selected at startup (3101 or 3102)'
   if ($port -notin '3101', '3102') { throw 'Enter the selected loopback port.' }
   $localBearer = Read-Host 'Local Web session token' -AsSecureString
   try {
       $requestHeaders = @{ Authorization = 'Bearer ' + [System.Net.NetworkCredential]::new('', $localBearer).Password }
       $base = "http://127.0.0.1:$port"
       (Invoke-WebRequest "$base/v1/member/context" -Headers $requestHeaders -SkipHttpErrorCheck).StatusCode
       (Invoke-WebRequest "$base/v1/chat" -Method Post -Headers $requestHeaders -ContentType 'application/json' `
           -Body '{"message":"Is MRI covered?"}' -SkipHttpErrorCheck).StatusCode
   } finally {
       $requestHeaders = $null
       $localBearer.Dispose()
   }
   ```

3. Have the Core operator confirm the matching synthetic AIS revoke response reported successful revocation and a subsequent authorized verifier check denied further protected reads with that revoked grant. Record timestamp, operation, and statuses only. If the app reports revocation unconfirmed, use its retry while available and check with Core before reusing the session. Close the browser Network panel and stop the startup script after cleanup.

Keep production disabled pending verified Member JWT delegation with subject binding, authenticated TLS, scoped workload credentials, OTP abuse controls, and redaction of Core URLs and search telemetry.

Run `node --experimental-strip-types --test tests/core-auth-response.test.ts tests/core-gateway.test.ts` for focused mocked checks and `npm test` for the full suite.
