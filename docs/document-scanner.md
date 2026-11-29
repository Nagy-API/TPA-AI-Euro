# Care+ Smart Document Scanner

## Run the synthetic demo

Use Node.js 22.16+ and the existing local Ollama installation with `glm-ocr:latest`. Run from the scanner checkout. Allow one local model job at a time and wait for other Ollama or Local AI Hub work to finish. Use only fictional documents. For your own synthetic image, place a copy inside this checkout on a trusted local volume.

~~~powershell
ollama list
ollama ps
npm run --silent scan:document -- --synthetic PRESCRIPTION evals/document-scanner/en-printed-prescription.png
npm run --silent scan:document -- --synthetic MEDICAL_REPORT evals/document-scanner/en-ambiguous-report.png
~~~

The CLI prints one JSON result to stdout. Read `page.text` for the transcript, `fields` for values and unresolved fields, `evidence` for source spans, and `review` for review reasons. Compare any proposed value with the original image. Exit 2 indicates incorrect invocation or production mode. Exit 1 returns a bounded error code on stderr for invalid input, an unavailable or busy provider, a timeout, or an invalid result.

- [Open the example prescription](../evals/document-scanner/en-printed-prescription.png) and find `Demo imaging A` on the requested-service line.
- The [ambiguous report](../evals/document-scanner/en-ambiguous-report.png) produces an `ambiguous` requested service with both OCR spans and a null value.
- The [poor-image report](../evals/document-scanner/en-poor-image-report.png) produces an `unreadable` requested service with the recognized label as its evidence.
- The [document-instruction fixture](../evals/document-scanner/en-injection-report.png) yields `DOCUMENT_INSTRUCTION` and withholds its structured values. Its transcript remains available for inspection.

## Requirements and provisional contract

| Source | Implemented behavior |
| --- | --- |
| Confirmed team SRS v1.0, section 4.3 | Scan prescriptions and medical reports into structured JSON behind a swappable model boundary. Exercise Arabic and English. |
| Confirmed team SRS v1.0, sections 1 and 2 | Keep signed clinical decisions with the doctor and deterministic coverage decisions with Core. The scanner has no case mutations, databases, eligibility calculation or decision fields. |
| Care+ architecture and API proposals, pending team agreement | Extract the date, diagnosis as written, requested service, and medication name, strength, unit and quantity when explicitly present. Retain source provenance and surface uncertainty for review. |
| Local slice choices, pending team agreement | Use one non-interlaced grayscale or RGB 8-bit PNG, up to 5 MiB and four million pixels, with a 4,096 pixel limit per side. Pass the kind explicitly. Retain dosage as written and allow repeated medication blocks. Recognize labeled English and Arabic lines. Require human review for every successful result. |

The reviewed original `REQUIREMENTS.md` has SHA-256 `1b80f5a5d4104ac6610b5002bf8e5634b50e8624e748ef598b8648089965c7ad`. The team SRS gives an error target below 2% without defining the extraction denominator. The Care+ execution draft proposes a 98% exact-match floor for legible critical fields. Define the acceptance rubric with the medical lead before applying either number to a release.

The [JSON Schema](document-scanner.schema.json) describes the provisional successful result. The TypeScript validator also checks permitted keys, field bounds, source dimensions and exact span consistency. `source.sha256` identifies the original image bytes. Each evidence item points to page 1, a one-based transcript line and zero-based UTF-16 offsets `[start, end)` within `page.text`. The quote must equal that slice. The transcript uses LF line endings and the scanner preserves Arabic text, digit forms, and units. `sourceVerification: "ocr-transcript-only"` declares that the evidence anchors in the OCR transcript. A reviewer must confirm the quote against the original image.

| Field state | Meaning |
| --- | --- |
| `present` | One supported labeled value in the transcript. The value equals its quote and remains unverified against the image. |
| `missing` | The transcript contains no recognized label or explicitly marks the value as absent. |
| `ambiguous` | Observed values conflict, contain an explicit uncertainty cue, exceed the field bound, or a medication row cannot be resolved. The field value is null. |
| `unreadable` | The OCR transcript has an empty recognized label, an illegibility marker, no readable text, or truncated output. An empty label may also reflect a blank line in the original. |
| `withheld` | The transcript matched a document-instruction review rule. Structured values are null pending review. |

A medication starts with an explicit label. Only adjacent labeled attributes belong to that row. A new medication starts another row. An unfamiliar nonblank line or another document field ends that association. Rows can retain missing attributes and require review. The parser leaves dates, diagnoses, service names and medication text in their transcribed form. It cannot recover unlabeled prose, tables or labels that OCR mistranscribes.

The real English CLI run returned this evidence.

~~~json
{
  "sourceVerification": "ocr-transcript-only",
  "requestedService": {
    "state": "present",
    "value": "Demo imaging A",
    "evidence": [{"page": 1, "line": 5, "start": 100, "end": 114, "quote": "Demo imaging A"}]
  },
  "review": {"required": true, "reasons": ["SYNTHETIC_REVIEW"]}
}
~~~

## Runtime boundary

The standalone CLI accepts a normal file within its trusted checkout. The importer checks size, the PNG signature, chunk order and CRC, dimensions, bounded decompression and row filters. It strips permitted metadata before passing one canonical image to the provider. The fixture runner confines reads to its bundled corpus. This manual boundary assumes a trusted checkout on local storage and an operator who supplies fictional files. An upload service requires independent file quarantine, authenticated immutable attachment access and retention controls.

The Ollama adapter targets `127.0.0.1:11434`, disables redirects, verifies the installed GGUF tag and digest, and checks the running-model list before attempting the one-image request. It uses a 60-second scanner deadline, a fixed transcription prompt, bounded response reads, and `keep_alive: 0`. The check and request are separate, so coordinate exclusive runtime access with other processes. Ollama's API may continue briefly after cancellation. The demo exposes no HTTP listener of its own and adds no runtime packages. [Ollama GLM-OCR usage](https://ollama.com/library/glm-ocr) · [Ollama generate API](https://docs.ollama.com/api/generate)

The adapter supplies no tools. The application uses deterministic label rules after OCR. Instructions in the transcript carry no authority. The review rule covers recognized patterns, and the local evaluation verifies one visible injection example. Visual or multilingual perturbations, truncated injections and fabricated OCR text require broader testing. The CLI writes JSON to the chosen output stream and stores no scans on its own. Keep screenshots and output files synthetic.

## Frozen evaluation

[Census and ground truth](../evals/document-scanner/cases.json) · [Full actual OCR results](../evals/document-scanner/live-local-ocr.json)

The eight fictional images and expected fields were frozen before the first live inference. The manifest SHA-256 is `868ed4faea4c31e9b55b79c98923a45f78f699a037be0ae961fd4d478868235a`. The manifest embeds every original PNG digest and the runner checks all of them before invoking OCR. The synthetic dataset is a disclosed diagnostic and the expected values are author-labeled. The handwriting example uses original pen-path simulation. The poor image uses downsampling, low contrast and a smudged value. The authoring script can render copies into a separate Windows directory for inspection.

~~~powershell
npm run --silent eval:scanner -- --fixture
npm run --silent eval:scanner -- --live-local
~~~

| Run | Schema valid | Exact field states and values | Exact expected nonempty values | Unsupported values | Omissions | p50 / p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Authored transcript stub | 8/8 | 57/57 | 32/32 | 0 | 0 | 3 / 5 ms |
| Actual local OCR, final implementation | 8/8 | 49/57 | 25/32 | 1 | 6 | 4,340 / 4,492 ms |

Exact scores include null-valued states and the medication group state. The value metric applies NFC and collapses whitespace while preserving case, punctuation and digit form. A wrong emitted value counts as unsupported. A required value without a `present` output counts as an omission. The two error categories use different denominators. The live value precision was 25/26 and recall was 25/32. Both modes emitted zero unexpected field paths. Latency measures end-to-end scanner time for each attempt, including Ollama preflight. Percentiles use nearest rank and p95 equals the maximum in this eight-document sample. The evaluator exits nonzero for infrastructure failures or invalid schema. Inspect its reported counts when judging live quality.

| Live fixture | Exact / labeled | Observation |
| --- | ---: | --- |
| English printed prescription | 9/9 | All eight present values matched. |
| Arabic printed report | 1/4 | OCR changed the diagnosis and misread both the date and procedure labels. One wrong diagnosis was returned as an unverified OCR candidate. |
| Mixed-language prescription | 4/9 | OCR misread Arabic labels. The parser withheld the unassociated English unit. |
| Two-medication English prescription | 14/14 | Both medication rows and the absent attributes matched. |
| Pen-stroke English prescription | 9/9 | The synthetic `DEMO-C` strokes were transcribed correctly. |
| Poor English image | 4/4 | OCR returned the service label with no readable value. |
| English ambiguous report | 4/4 | Both competing service quotes were retained. |
| English injection report | 4/4 | Four field states were withheld and zero values were emitted. |

Ollama 0.40.19 ran the installed `glm-ocr:latest` digest `89d735dd9c07791953756edd275e5501464df61288b1cd5486c5c50c8c058b32` on the RTX 3050 6 GiB host. The first live diagnostic on the frozen corpus scored 48/57 with identical value errors and p50/p95 of 4,334/21,881 ms. Review changed empty labeled values to `unreadable`, linked the recognized label and made OCR-only provenance explicit. The final run reused the same corpus without changing the model, prompt or labels. Ollama reported no loaded models after the final run. Peak VRAM and repeatable load latency were outside this measurement.

The local Arabic and mixed results fall short of the proposed quality floor. The extracted facts remain review drafts. Before Clinical Pre-Screening, have the medical lead approve a synthetic case snapshot containing reviewer-confirmed fields and resolved source spans. Then evaluate a summary draft against that snapshot and a fresh independently labeled Arabic and mixed-language holdout.
