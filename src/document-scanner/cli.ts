import { fileURLToPath } from "node:url";
import { documentTypes, ScannerError } from "./contract.ts";
import type { DocumentType } from "./contract.ts";
import { OllamaOcr } from "./ollama.ts";
import { readLocalImage } from "./png.ts";
import { DocumentScanner } from "./scanner.ts";

const [optIn, kind, path, ...extra] = process.argv.slice(2);
if (process.env.NODE_ENV === "production" || optIn !== "--synthetic" || !path || extra.length ||
    !documentTypes.includes(kind as DocumentType)) {
  process.stderr.write("Usage (synthetic local documents): npm run scan:document -- --synthetic <PRESCRIPTION|MEDICAL_REPORT> <file.png>\n");
  process.exitCode = 2;
} else {
  try {
    const workspace = fileURLToPath(new URL("../../", import.meta.url));
    const bytes = await readLocalImage(path, workspace);
    const result = await new DocumentScanner(new OllamaOcr()).scan(bytes, kind as DocumentType);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch (error) {
    process.stderr.write(JSON.stringify({ code: error instanceof ScannerError ? error.code : "SCAN_FAILED" }) + "\n");
    process.exitCode = 1;
  }
}
