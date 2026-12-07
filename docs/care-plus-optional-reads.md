# Optional Care+ Core reads

Both capabilities are prepared for a future trusted server caller. The current Web app and inference composition register neither read. Keep the capabilities off until the system owner approves the channel and use case.

| Capability | Approved Core operation | Server startup flag |
| --- | --- | --- |
| GPS nearest providers | `GET /api/AiGateway/{memberToken}/nearest-providers` | `TPA_CORE_ENABLE_NEAREST_PROVIDERS` |
| One claim's status | `GET /api/AiGateway/{memberToken}/claims/{claimNumber}` | `TPA_CORE_ENABLE_CLAIM_LOOKUP` |

An unset flag or any value other than `true` leaves that capability disabled. The Web Core bootstrap passes these flags into the adapter. A separately composed server can set `optionalCapabilities.nearestProviders` or `optionalCapabilities.claimLookup` to `true` on `CoreGatewayAdapter`. Restart the process to change its configuration. Even when enabled, the existing Web app has no HTTP or chat entry point for these reads. The adapter rejects disabled calls before requesting credentials, AIS issuance, context or capability data.

## Activation requirements

- Add a trusted, explicitly approved caller through the [server-only port](../src/ports/core-optional-reads.ts). Resolve the canonical verified session on the server and preserve cancellation. The authenticated member and tenant come from the existing session. For any future channel, enforce capability authorization before exposing the action and again before dispatch.
- For GPS, obtain coordinates from a trusted structured user action with consent. Supply finite latitude and longitude within `[-90, 90]` and `[-180, 180]`. The optional type filter accepts the approved OpenAPI provider types. The adapter requires explicit coordinates to avoid the upstream default location. It accepts only rows Core marks as in-network, validates the requested type when supplied, and projects display names, provider code, type and distance in kilometers. An empty array is a valid result.
- For claims, supply one approved reference from a trusted structured selection or input. The adapter accepts 1 to 64 ASCII letters, digits, hyphens or underscores, with an alphanumeric first character. Core enforces claim ownership. The adapter verifies the echoed reference and the same AIS token before returning status, amounts in EGP and UTC timestamps. It preserves explicit nulls on nullable fields and collapses upstream claim `401`, `403` and `404` into `CLAIM_UNAVAILABLE`. Withhold service descriptions, review notes, payout details and policy numbers from this read's projection.

Both operations use the existing AIS scope and context verification, token and session expiry fences, staff authentication, cancellation and deadlines. Keep references and GPS coordinates out of logs and inference payloads. Any later live acceptance should use the authorized synthetic environment and its existing operator procedure, including staff authorization and member verification.

## Acceptance procedure

Run the fixture cases on a host that allows a loopback HTTP connection. They use the real Core adapter and Web composition with injected synthetic transport.

```powershell
$env:ALLOW_PAID_LLM = 'false'
node --experimental-strip-types --test --test-name-pattern='^Optional Core' tests/core-gateway.test.ts
```

1. Confirm defaults deny both calls and the fixture observes zero upstream requests, including AIS issuance.
2. Enable GPS alone in the fixture. Confirm precise query construction, in-network and type validation, empty and malformed results, a safe projection and continued denial of claims. Confirm bad coordinates, expired sessions and a disabled claim read cause zero new dispatches.
3. Enable claims alone. Confirm a scoped request, matching claim and AIS metadata, a redacted projection and continued denial of GPS. Compare the same unavailable outcome for synthetic ownership denials and missing references. Confirm a foreign tenant, unbound session, revoked session, malformed data and cancellation suppress data release.
4. Exercise the Web composition with flags unset and with both set. Confirm the capability paths return `404` and existing provider and claims phrases return portal guidance with zero Core calls. Review the inference definitions for continued absence of those capabilities before exposing any approved channel action.
5. If the owner requests channel activation, repeat the enabled checks on the approved synthetic environment using a consented test location, an owned fictional claim and the approved denied/missing cases. Record operation, UTC time, outcome and match status. Disable both flags and restart after acceptance. Live activation is pending that product decision.

## Conversational AI orchestration handoff

Start with the accepted policy and service flows. Keep the inference layer responsible for intent evidence. Keep verification, tool selection, argument validation, session scope, cancellation and response projection in deterministic code. Evaluate Arabic and English routing against the existing fixtures before connecting additional reads. Provider text search and single pre-approval status stay deferred until explicitly requested and backed by approved Core contracts. Full listings, pagination and directory browsing stay in the application. Recommended model and reasoning effort is **GPT-6.2 Sol — High**.
