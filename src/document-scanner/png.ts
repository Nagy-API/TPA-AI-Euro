import { createHash } from "node:crypto";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { crc32, inflateSync } from "node:zlib";
import { isRecord, ScannerError } from "./contract.ts";
import type { ValidatedImage } from "./contract.ts";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_PIXELS = 4_000_000;
const SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
// These chunks never enter inference and their compressed contents are never read.
const STRIPPED_METADATA = new Set(["tEXt", "zTXt", "iTXt", "iCCP", "pHYs", "eXIf", "tIME", "gAMA", "cHRM", "sRGB", "sBIT", "bKGD"]);

function invalid(): never {
  throw new ScannerError("INVALID_DOCUMENT");
}

function unsupported(): never {
  throw new ScannerError("UNSUPPORTED_DOCUMENT");
}

function isNetworkPath(path: string): boolean {
  return /^[\\/]{2}/.test(path);
}

export async function readLocalImage(path: string, trustedRoot: string): Promise<Buffer> {
  if (isNetworkPath(path) || /^[A-Za-z]:[^\\/]/.test(path) ||
      path.replace(/^[A-Za-z]:/, "").includes(":")) return invalid();
  const localName = relative(resolve(trustedRoot), resolve(path));
  if (!localName || localName === ".." || localName.startsWith(".." + sep) || isAbsolute(localName)) return invalid();
  try {
    const root = await realpath(trustedRoot);
    if (isNetworkPath(root)) return invalid();
    // Inspect directories without following junctions or symbolic links inside the trusted root.
    let parent = root;
    const folder = dirname(localName);
    if (folder !== ".") {
      for (const segment of folder.split(sep)) {
        parent = join(parent, segment);
        if (!(await lstat(parent)).isDirectory()) return invalid();
      }
    }
    const filePath = join(root, localName);
    const stat = await lstat(filePath);
    if (!stat.isFile()) return invalid();
    if (stat.size > MAX_IMAGE_BYTES) throw new ScannerError("DOCUMENT_TOO_LARGE");
    const resolvedFile = await realpath(filePath);
    if (relative(filePath, resolvedFile) !== "") return invalid();
    const file = await open(resolvedFile, "r");
    try {
      if (!(await file.stat()).isFile()) return invalid();
      const data = Buffer.alloc(MAX_IMAGE_BYTES + 1);
      let offset = 0;
      while (offset < data.length) {
        const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
        if (!bytesRead) return data.subarray(0, offset);
        offset += bytesRead;
      }
      throw new ScannerError("DOCUMENT_TOO_LARGE");
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error instanceof ScannerError) throw error;
    return invalid();
  }
}

export function validatePng(input: Buffer): ValidatedImage {
  if (input.length > MAX_IMAGE_BYTES) throw new ScannerError("DOCUMENT_TOO_LARGE");
  if (!input.subarray(0, 8).equals(SIGNATURE)) return unsupported();

  let header: Buffer | undefined;
  let ended = false;
  let dataClosed = false;
  const data: Buffer[] = [];
  let offset = 8;
  let chunkCount = 0;
  while (offset < input.length) {
    if (++chunkCount > 1024 || input.length - offset < 12) return invalid();
    const length = input.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > input.length) return invalid();
    const type = input.toString("latin1", offset + 4, offset + 8);
    if (crc32(input.subarray(offset + 4, end - 4)) !== input.readUInt32BE(end - 4)) return invalid();
    if (!header && type !== "IHDR") return invalid();
    if (type === "IHDR") {
      if (header || length !== 13) return invalid();
      header = input.subarray(offset + 8, end - 4);
    } else if (type === "IDAT") {
      if (dataClosed) return invalid();
      data.push(input.subarray(offset + 8, end - 4));
    } else if (type === "IEND") {
      if (length !== 0 || end !== input.length || !data.length) return invalid();
      ended = true;
    } else if (!STRIPPED_METADATA.has(type)) {
      return unsupported();
    } else if (data.length) {
      dataClosed = true;
    }
    offset = end;
  }
  if (!header || !ended) return invalid();
  const width = header.readUInt32BE();
  const height = header.readUInt32BE(4);
  const color = header[9];
  if (!width || !height || width > 4096 || height > 4096 || width * height > MAX_PIXELS) return unsupported();
  if (header[8] !== 8 || (color !== 0 && color !== 2) || header[10] || header[11] || header[12]) return unsupported();
  const rowSize = 1 + width * (color === 2 ? 3 : 1);
  const decodedSize = height * rowSize;
  const compressed = Buffer.concat(data);
  try {
    const decoded: unknown = inflateSync(compressed, { maxOutputLength: decodedSize, info: true });
    // The info:true overload returns { buffer, engine } at runtime.
    if (!isRecord(decoded) || !Buffer.isBuffer(decoded.buffer) || !isRecord(decoded.engine) ||
        decoded.engine.bytesWritten !== compressed.length || decoded.buffer.length !== decodedSize) return invalid();
    for (let row = 0; row < decodedSize; row += rowSize) {
      if (decoded.buffer[row] > 4) return invalid();
    }
  } catch {
    return invalid();
  }

  function pngChunk(type: string, payload: Buffer): Buffer {
    const chunk = Buffer.alloc(payload.length + 12);
    chunk.writeUInt32BE(payload.length);
    chunk.write(type, 4, 4, "ascii");
    payload.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, chunk.length - 4)), chunk.length - 4);
    return chunk;
  }

  return {
    source: { sha256: createHash("sha256").update(input).digest("hex"), mediaType: "image/png", pages: 1, width, height },
    bytes: Buffer.concat([SIGNATURE, pngChunk("IHDR", header), pngChunk("IDAT", compressed),
      pngChunk("IEND", Buffer.alloc(0))])
  };
}
