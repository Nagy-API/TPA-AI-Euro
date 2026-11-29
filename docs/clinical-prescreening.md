# Care+ Clinical Pre-Screening V0.1

This is a local synthetic demonstration of the Care+ SRS §1.3 and §4.3 workbench summary flow. The contract is provisional pending medical-lead approval. The clinician retains signed decision authority. Core owns case state and coverage decisions.

## Run the demo

Run from this checkout with Node 22.16+.

~~~powershell
npm run demo:clinical -- --synthetic en
npm run demo:clinical -- --synthetic ar
npm run demo:clinical -- --synthetic injection
npm run demo:clinical -- --synthetic ar --interactive
~~~

The first three runs replay explicit, pre-scripted synthetic reviewer choices. The interactive terminal asks the operator to look at each original PNG and confirm, correct or reject the field. Open the printed fixture path in an image viewer. For the Arabic case, the expected demo choices are `correct` for the date, concern and requested service. In the English case, the low-contrast service is unreadable. After rendering the draft, the interactive flow can record a separate simulated clinician acknowledgement in the process. All data comes from the existing scanner corpus.

The optional `--ollama` flag uses the already installed local `qwen3:4b-instruct`. Check `ollama list`, `ollama ps` and GPU availability first. Only run while the runtime and GPU are free. The adapter checks the local GGUF tag and model list, uses one bounded request with a 30-second workflow deadline, and requests unload after completion. Runtime preflight and inference are separate operations. Fixture mode runs without Ollama or GPU. Both modes are disabled when the CLI runs in production mode.

## Provisional contracts

| Contract | Required behavior |
| --- | --- |
| Reviewer grant | Server-side synthetic session object bound to actor, role, tenant and case in the local registry. The workbench operator is simulated. |
| Review packet | One slot per attachment and supported field. An OCR state and value may be present. A separate evidence catalog identifies the original image, immutable attachment version and SHA-256, page 1, reviewer-readable source region and its manually transcribed quote. The fixture loader checks the original image and OCR record against the pinned version 1 source hash. |
| Review action | `confirmed` requires a present candidate and exact match to the source quote. `corrected` takes the registered original source quote when the candidate differs or is absent. `rejected` records a missing, unreadable or unsafe reason and contributes no fact. Every slot requires a decision. A quarantined source can only be rejected as unsafe. |
| `CaseSnapshot` 0.1 | Synthetic discriminator, snapshot/case/tenant IDs, locale, revision, issuance and expiry in epoch milliseconds, verified facts and unresolved review records. Each fact preserves an evidence reference, reviewer identity, time and action. The workflow accepts only the current issued snapshot and enforces its 15-minute lifetime and revocation. |
| Provider | `propose({ locale, facts }, signal)` receives ephemeral fact IDs and field tags and returns one exact permutation as `{ orderedFactIds }`. The adapter receives no OCR, quotes, case references, or attachment paths. All returned data is untrusted. |
| `ClinicalSummaryDraft` 0.1 | Source-attributed statements with fact IDs and evidence references, missing fields, conflicting alternatives with citations and per-source unresolved items. Document dates can coexist across attachments. Conflicting concerns and services remain in the conflict list. The draft always has `status: "needs-clinician-review"` and `clinicalUsePermitted: false`. |

The current fields are document date, concern as documented, and requested service. A documented concern represents the document's wording. Separate dates by source and preserve original Arabic and English values. Where there are distinct verified concerns or services, the draft cites the competing sources and leaves reconciliation with the clinician. Medication rows and historical records are outside the provisional slice.

The service checks case access and snapshot currency before and after provider work. An invalid provider proposal, timeout or upstream failure returns a bounded error. When there are zero unconflicted facts, the workflow reports missing or conflicting information without calling the provider. It reads neither raw OCR instructions nor provider-written prose into the summary. The acknowledgement is a synthetic review event, and the demo has no path for release into clinical use, treatment, coverage, case decisions or case updates.

## Verification and limits

~~~powershell
node --experimental-strip-types --test tests/clinical-prescreening.test.ts
node --experimental-strip-types --test --test-reporter=tap 'tests/*.test.ts'
python scripts/validate_repository.py
~~~

English exercises conflicting documented concerns and an unreadable source. Arabic corrects a known bad OCR value and restores the source-supported date and service. The injection case quarantines an attachment with embedded instructions. These examples exercise the workflow. A live Ollama run exercises the ordering protocol and does not measure clinical accuracy.

### Local checkpoint results

On 2026-11-29 the 114 tests passed on Node 24.14.1, including all 11 clinical tests. Strict TypeScript 5.9.3 no-emit passed on 45 files, and documentation validation passed. The three scripted cases ran, and the terminal walkthrough recorded a simulated acknowledgement for the Arabic draft. The Ollama wire stub passed. Local live inference was skipped while another GPU workload was active.

The in-memory registry, actor assignments and manually transcribed region catalog model the boundary for bundled fixtures. They provide no production authentication, persistent audit, user uploads, document correction UI, encrypted storage, or real Core connector. Before expanding the slice, agree the snapshot and source-annotation contract with the medical lead and Core, then score a fresh independently labeled Arabic and mixed-language holdout. [Scanner contract](document-scanner.md)
