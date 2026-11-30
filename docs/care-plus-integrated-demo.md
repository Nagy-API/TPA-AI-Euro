# Care+ Integrated Demo

Run the four synthetic flows from the repository root on `codex/care-plus-integrated-demo`. Use Node.js 22.16.0 (the CI baseline) or the supported newer Node, plus Python for the repository validator. The application has zero npm dependencies. The fixtures run without credentials, GPU, a local model or external services.

| Source checkpoint | Commit |
| --- | --- |
| Conversation and WhatsApp, Draft #22 | `2b8fb71e7407850e1458d6bae71dc1ee5482f747` |
| Smart Document Scanner, Draft #23 | `a54e649d6b7838c5e1394737b21409f6dbd25a42` |
| Clinical Pre-Screening, Draft #24 | `a670c8014b26aa19ee39e018401dcb8f35fb9cc5` |

## 1. Verified Web assistant

Start the local Web Demo in PowerShell. Use a terminal dedicated to the demo.

```powershell
$env:NODE_ENV = 'development'
$env:ALLOW_PAID_LLM = 'false'
$env:ENABLE_DEMO_AUTH = 'true'
$env:DEMO_AUTH_MODE = 'verified'
$env:DEMO_INTENT_MODE = 'fixture'
$env:PORT = '3000'
npm run dev
```

1. Open [the loopback Web Demo](http://127.0.0.1:3000/demo). Select Gold and enter its public synthetic code `135790`.
2. Send «هل الرنين المغناطيسي مغطى؟» then «وطب نسبة التحمل كام؟». Expect Gold's 20% co-pay, EGP 5,000 remaining and mandatory prior approval. Finish both turns within the two-minute topic window.
3. Log out, select Silver and verify with `246801`. Send the same follow-up first. Expect clarification. Ask the explicit MRI question and expect Silver's exclusion.

Stop the loopback server with Ctrl+C. The browser exercise uses the deterministic fixture mode. The bounded experimental resolver and V0.6 transport contracts are exercised by the stub commands under [Complete verification](#complete-verification).

## 2. Signed WhatsApp adapter

```powershell
node --experimental-strip-types --test tests/whatsapp.test.ts
```

The suite starts the adapter on loopback with a fictional webhook secret, signs the fixture webhook bodies and captures the outbound Graph requests in memory. It checks the Gold verification and MRI journey, the 20% follow-up and separate Silver or VIP scopes. It also checks missing and invalid signatures, OTP expiry, logout, duplicate delivery, provider errors and the rejection of non-text events. Use this entry point for the offline demo. The adapter applies its own verification per sender.

## 3. Smart Document Scanner

```powershell
npm run --silent eval:scanner -- --fixture
```

Expect 8/8 schema-valid outputs, 57/57 exact field states and values, 32/32 expected values, and zero unsupported extractions or omissions. Compare the `present` field values and page/line evidence with the bundled PNGs. The replay uses authored transcripts and marks evidence `ocr-transcript-only` for human review. Review the unresolved service for the low-contrast English report and withheld fields for the instruction-bearing report. [Scanner corpus and metric definitions](document-scanner.md)

## 4. Clinical Pre-Screening

```powershell
npm run --silent demo:clinical -- --synthetic en
npm run --silent demo:clinical -- --synthetic ar
npm run --silent demo:clinical -- --synthetic injection
```

This path pairs the scanner stack's pinned recorded OCR with the original PNGs and authored source evidence. The CLI replays scripted reviewer decisions and issues a case snapshot from those decisions. The provider receives ephemeral fact IDs and field types. The renderer attaches reviewed evidence to each drafted statement.

| Case | Expected draft |
| --- | --- |
| English | Three statements, one conflict and one unresolved field from the low-contrast source. |
| Arabic | Three evidence-linked statements. Review corrects the OCR concern and restores the missing date and requested service. |
| Quarantine | Zero statements and three unresolved fields. The source contributes no facts. |

Every case ends in `needs-clinician-review` with `clinicalUsePermitted: false`. The clinical grant is bound to case, tenant and role. Clinical output stays within the synthetic clinician flow. [Evidence review and interactive CLI](clinical-prescreening.md)

## Complete verification

Run the following from the integrated branch after setting `ALLOW_PAID_LLM` to `false`. Treat any nonzero exit code as a failed check.

```powershell
npm test
npm run eval:cases
npm run --silent eval:v06 -- --stub --corpus care-plus
npm run --silent eval:v06 -- --stub-ollama --corpus care-plus
npm run --silent eval:scanner -- --fixture
npm run --silent demo:clinical -- --synthetic en
npm run --silent demo:clinical -- --synthetic ar
npm run --silent demo:clinical -- --synthetic injection
git diff --check
```

Each disclosed bilingual replay should match 34/34 turns, 12/12 conversations, 18/18 scoped reads and 18/18 labeled fact opportunities, with zero wrong-scope, unexpected or unauthorized reads. Six reads use the deterministic follow-up path. The full test suite covers the Web and WhatsApp HTTP routes, evidence validation, reviewer/clinician separation and stale or revoked snapshots.

Run the repository docs and fixture validator over the Git-tracked files. This keeps other local material outside the validation scope.

```powershell
@'
from pathlib import Path
import fnmatch
import runpy
import subprocess

root = Path.cwd().resolve()
names = subprocess.check_output(["git", "ls-files", "--cached", "-z"]).decode("utf-8")
tracked = [root / name for name in names.split("\x00") if name]

def tracked_rglob(directory, pattern):
    if directory != root:
        raise ValueError("Unexpected validator root")
    return iter(path for path in tracked if fnmatch.fnmatchcase(path.name, pattern))

Path.rglob = tracked_rglob
runpy.run_path("scripts/validate_repository.py", run_name="__main__")
'@ | python -
```

For strict TypeScript verification, use an existing TypeScript 5.9.3 installation and point `$nodeTypeRoots` at the local `@types` directory containing Node 22 declarations.

```powershell
$files = @(rg --files src scripts tests -g '*.ts')
tsc --noEmit --strict --target ES2022 --module NodeNext --allowImportingTsExtensions --typeRoots $nodeTypeRoots --types node @files
```

Independent conversation acceptance, live Meta/mobile acceptance, the Arabic and mixed-language OCR quality rubric, medical-lead approval, and signed Core contracts remain open. [Recorded integration evidence](../PROJECT_STATUS.md#care-integrated-demo)
