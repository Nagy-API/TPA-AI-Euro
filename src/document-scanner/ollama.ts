import { isRecord, ScannerError, SHA256 } from "./contract.ts";
import type { OcrProvider, OcrResult, VisionRequest } from "./contract.ts";

const ENDPOINT = "http://127.0.0.1:11434";
const MODEL = "glm-ocr:latest";
const MAX_RESPONSE_BYTES = 128 * 1024;

export class OllamaOcr implements OcrProvider {
  private readonly fetcher: typeof fetch;

  constructor(fetcher: typeof fetch = fetch) {
    this.fetcher = fetcher;
  }

  async recognize({ image, signal }: VisionRequest): Promise<OcrResult> {
    const manifest = await this.read("/api/tags", signal);
    const installed = isRecord(manifest) && Array.isArray(manifest.models)
      ? manifest.models.find((entry: unknown) => isRecord(entry) && entry.name === MODEL) as unknown : null;
    if (!isRecord(installed) || installed.remote_model || installed.remote_host ||
        typeof installed.size !== "number" || installed.size <= 0 ||
        !isRecord(installed.details) || installed.details.format !== "gguf" ||
        typeof installed.digest !== "string" || !SHA256.test(installed.digest)) {
      throw new ScannerError("OCR_MODEL_UNAVAILABLE");
    }

    const running = await this.read("/api/ps", signal);
    if (!isRecord(running) || !Array.isArray(running.models)) throw new ScannerError("OCR_INVALID_RESPONSE");
    if (running.models.length !== 0) throw new ScannerError("OCR_RUNTIME_BUSY");

    const result = await this.read("/api/generate", signal, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: MODEL, prompt: "Text Recognition:", images: [image.bytes.toString("base64")],
        stream: false, keep_alive: 0,
        options: { temperature: 0, num_ctx: 4096, num_predict: 1024 }
      })
    });
    if (!isRecord(result) || result.model !== MODEL || result.done !== true ||
        typeof result.response !== "string" || (result.done_reason !== "stop" && result.done_reason !== "length")) {
      throw new ScannerError("OCR_INVALID_RESPONSE");
    }
    return {
      text: result.response, truncated: result.done_reason === "length",
      processor: { engine: "ollama", model: MODEL, modelDigest: installed.digest }
    };
  }

  private async read(path: "/api/tags" | "/api/ps" | "/api/generate", signal: AbortSignal, init?: RequestInit): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetcher(ENDPOINT + path, { ...init, redirect: "error", signal });
    } catch {
      throw new ScannerError("OCR_UNAVAILABLE");
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {});
      throw new ScannerError(response.status === 404 && path === "/api/generate" ? "OCR_MODEL_UNAVAILABLE" : "OCR_UNAVAILABLE");
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        signal.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_RESPONSE_BYTES) throw new Error();
        chunks.push(value);
      }
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) as unknown;
    } catch {
      throw new ScannerError("OCR_INVALID_RESPONSE");
    } finally {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}
