import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { chatTimeout, type CoverageAssistant } from "./coverage-assistant.ts";
import { replyLocale, type ReplyLocale } from "./reply-locale.ts";
import type { DemoMemberAuth } from "./demo-auth/member-auth.ts";
import { CHAT_REQUEST_TIMEOUT_MS } from "./contracts.ts";
import { renderCategoryEstimate } from "./core-member-replies.ts";
import { CoreReadError, parseCategoryEstimate, type CoreMemberBackend, type CoreReadCode } from "./ports/core-member.ts";

const MAX_BYTES = 2048;
const CHAT_BROWSER_GRACE_MS = 5_000;
const CHALLENGES_PATH = "/v1/member-auth/challenges";
const VERIFY_PATH = /^\/v1\/member-auth\/challenges\/([A-Za-z0-9_-]{43})\/verify$/;
const LOGOUT_PATH = "/v1/member-auth/logout";
const CORE_CONTEXT_PATH = "/v1/member/context";
const CORE_ESTIMATE_PATH = "/v1/member/coverage-estimate";
const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?$/i;
const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

const DEMO_PAGE = readFileSync(new URL("./web-demo/index.html", import.meta.url), "utf8");
const DEMO_ASSETS = new Map<string, { type: string; body: Buffer }>(([
  ["/demo/style.css", "style.css", "text/css"],
  ["/demo/chat.js", "chat.js", "text/javascript"]
] as const).map(([path, file, type]) => [
  path, { type, body: readFileSync(new URL(`./web-demo/${file}`, import.meta.url)) }
] as const));

type DemoDisplayMode = boolean | "hub" | "ollama-v05";

function demoPage(mode: DemoDisplayMode, chatTimeoutMs: number) {
  const experimental = mode === "hub" || mode === "ollama-v05";
  const label = experimental ? `Synthetic Data / ${mode === "hub" ? "Local AI Hub" : "Local Ollama"} / V0.5` :
    mode ? "Synthetic Data / Local Ollama" : "Synthetic Data / Offline Simulation / Not Real AI";
  const description = experimental ? "محادثة بموديل محلي وتغطية من بيانات وثائق تجريبية. استخدم بيانات وهمية فقط." : mode
    ? "اختيار الخدمة بموديل محلي. استخدم بيانات اختبار وهمية فقط."
    : "محاكاة بدون اتصال خارجي. استخدم بيانات اختبار وهمية فقط.";
  return {
    type: "text/html",
    body: Buffer.from(DEMO_PAGE.replace("{{demo-mode-label}}", label)
      .replace("{{demo-mode-description}}", description)
      .replace("{{chat-timeout-ms}}", String(chatTimeoutMs + CHAT_BROWSER_GRACE_MS)))
  };
}

function writeDemoAsset(res: ServerResponse, asset: { type: string; body: Buffer }): void {
  res.writeHead(200, {
    "content-type": `${asset.type}; charset=utf-8`,
    "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer"
  });
  res.end(asset.body);
}

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage, destroyOnReturn = true): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn })) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;
    if (length > MAX_BYTES) throw new Error("PAYLOAD_TOO_LARGE");
    chunks.push(buffer);
  }
  const json: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (typeof json !== "object" || json === null || Array.isArray(json)) return {};
  return json as Record<string, unknown>;
}

function isLocalRequest(req: IncomingMessage): boolean {
  return LOOPBACK_ADDRESSES.has(req.socket.remoteAddress ?? "") &&
    LOOPBACK_ADDRESSES.has(req.socket.localAddress ?? "") &&
    LOOPBACK_HOST.test(req.headers.host ?? "");
}

type CoreOperation = "context" | "coverage-estimate" | "logout";
export type CoreReadEvent = Readonly<{ operation: CoreOperation; code: CoreReadCode }>;
type CoreMemberRoutes = Readonly<{
  backend: CoreMemberBackend;
  report?: (event: CoreReadEvent) => void;
}>;

function readCoreBearer(req: IncomingMessage): string | undefined {
  return /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? "")?.[1];
}

async function serveCoreMember(
  req: IncomingMessage, res: ServerResponse, core: CoreMemberRoutes, operation: CoreOperation
): Promise<void> {
  const token = readCoreBearer(req);
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
    if (!res.destroyed && !res.writableEnded) {
      res.setHeader("connection", "close");
      writeJson(res, 504, { error: "CORE_TIMEOUT" });
    }
  }, CHAT_REQUEST_TIMEOUT_MS);
  function onClose() { controller.abort(); }
  res.once("close", onClose);
  try {
    if (!token) throw new CoreReadError("VERIFICATION_REQUIRED");
    if (operation === "logout") {
      await core.backend.revokeSession(token);
      if (!res.destroyed && !res.writableEnded) writeJson(res, 200, { sessionRevoked: true });
      return;
    }
    const session = await core.backend.resolveSession(token);
    if (!session) throw new CoreReadError("VERIFICATION_REQUIRED");
    const signal = controller.signal;
    let body;
    if (operation === "context") {
      body = await core.backend.getMemberContext(session, signal);
    } else {
      const json = await readBody(req, false);
      const estimate = parseCategoryEstimate(json);
      const result = await core.backend.estimateCategoryCoverage(session, estimate, signal);
      body = { code: "CATEGORY_COVERAGE_ESTIMATE", answer: renderCategoryEstimate(result) };
    }
    if (await core.backend.resolveSession(token) !== session) throw new CoreReadError("VERIFICATION_REQUIRED");
    if (!signal.aborted && !res.destroyed) writeJson(res, 200, body);
  } catch (error) {
    if (controller.signal.aborted || res.destroyed) return;
    const tooLarge = error instanceof Error && error.message === "PAYLOAD_TOO_LARGE";
    if (tooLarge) res.setHeader("connection", "close");
    const invalidBody = tooLarge || error instanceof SyntaxError;
    const code = error instanceof CoreReadError ? error.code : invalidBody ? "INVALID_ESTIMATE" : "CORE_UNAVAILABLE";
    if (code === "CORE_UNAVAILABLE" || code === "CORE_AUTH_UNAVAILABLE" || code === "INVALID_CORE_RESPONSE" || code === "CORE_TIMEOUT") {
      try { core.report?.({ operation, code }); } catch { /* Diagnostics must not affect the response. */ }
    }
    const status = code === "VERIFICATION_REQUIRED" ? 401 : code === "INVALID_ESTIMATE" ? 400 :
      code === "CORE_TIMEOUT" ? 504 : code === "INVALID_CORE_RESPONSE" ? 502 : 503;
    writeJson(res, status, { error: code });
  } finally {
    clearTimeout(timeout);
    res.off("close", onClose);
  }
}

/** Both the verified and compatibility demos require explicit enablement and loopback HTTP. */
export function createDemoServer(
  assistant: CoverageAssistant | undefined, demoEnabled: boolean, memberAuth?: DemoMemberAuth,
  displayMode: DemoDisplayMode = false, chatTimeoutMs = CHAT_REQUEST_TIMEOUT_MS, core?: CoreMemberRoutes
) {
  const page = demoPage(displayMode, chatTimeoutMs);
  return createServer(async (req, res) => {
    if (req.url === "/health" && req.method === "GET") {
      writeJson(res, 200, { status: "ok", mode: core ? "core-synthetic-dev" : "demo", productionReady: false });
      return;
    }
    const chat = !!assistant && req.url === "/v1/chat";
    const identify = req.url === CHALLENGES_PATH;
    const verify = VERIFY_PATH.exec(req.url ?? "");
    const logout = req.url === LOGOUT_PATH;
    const coreOperation = core && (
      req.method === "GET" && req.url === CORE_CONTEXT_PATH ? "context" :
      req.method === "POST" && req.url === CORE_ESTIMATE_PATH ? "coverage-estimate" :
      req.method === "POST" && logout ? "logout" : undefined);
    const asset = req.method === "GET" && memberAuth
      ? req.url === "/demo" ? page : DEMO_ASSETS.get(req.url ?? "")
      : undefined;
    const api = req.method === "POST" && (chat || (memberAuth && (identify || verify || logout)));
    if (!asset && !api && !coreOperation) {
      writeJson(res, 404, { error: "NOT_FOUND" });
      return;
    }
    if (!demoEnabled || process.env.NODE_ENV === "production" || !isLocalRequest(req)) {
      writeJson(res, 503, { error: "DEMO_DISABLED" });
      return;
    }
    const origin = req.headers.origin;
    if ((memberAuth || core) && origin !== undefined && origin !== "http://" + req.headers.host?.toLowerCase()) {
      writeJson(res, 403, { error: "ORIGIN_NOT_ALLOWED" });
      return;
    }
    if (asset) {
      writeDemoAsset(res, asset);
      return;
    }
    if (core && coreOperation) {
      await serveCoreMember(req, res, core, coreOperation);
      return;
    }
    if (!assistant) {
      writeJson(res, 404, { error: "NOT_FOUND" });
      return;
    }
    const header = req.headers["x-demo-session"];
    const token = core ? readCoreBearer(req) : typeof header === "string" ? header : undefined;
    if (memberAuth && logout) {
      if (token) memberAuth.revokeSession(token);
      writeJson(res, 200, { sessionRevoked: true });
      return;
    }
    const controller = chat ? new AbortController() : undefined;
    let timeoutLocale: ReplyLocale = "ar-EG";
    const requestDeadline = chat ? Date.now() + chatTimeoutMs : undefined;
    const deadline = controller && setTimeout(() => {
      controller.abort();
      if (!res.destroyed && !res.writableEnded) {
        const reply = chatTimeout(timeoutLocale);
        writeJson(res, reply.status, { code: reply.code, answer: reply.answer });
      }
    }, chatTimeoutMs);
    function onClose() {
      controller?.abort();
      clearTimeout(deadline);
    }
    if (controller) res.once("close", onClose);

    try {
      const json = await readBody(req);
      if (controller?.signal.aborted || res.destroyed) return;
      if (memberAuth && identify) {
        writeJson(res, 202, memberAuth.identify(json.memberIdentifier));
        return;
      }
      if (memberAuth && verify) {
        const session = memberAuth.verify(verify[1], json.oneTimeCode);
        writeJson(res, session ? 200 : 401, session ?? { error: "VERIFICATION_FAILED" });
        return;
      }
      if (core && Object.keys(json).some((key) => key !== "message" && key !== "locale")) {
        writeJson(res, 400, { error: "INVALID_CHAT_REQUEST" });
        return;
      }
      const locale = json.locale;
      if (locale !== undefined && locale !== "ar-EG" && locale !== "en") {
        writeJson(res, 400, { error: "INVALID_LOCALE" });
        return;
      }
      timeoutLocale = replyLocale(json.message, locale);
      const reply = await assistant.answer(token, json.message, controller?.signal, requestDeadline, locale);
      if (controller?.signal.aborted || res.destroyed) return;
      writeJson(res, reply.status, { code: reply.code, answer: reply.answer });
    } catch {
      if (!res.destroyed && !res.writableEnded) writeJson(res, 400, { error: "INVALID_JSON_OR_TOO_LARGE" });
    } finally {
      clearTimeout(deadline);
      res.off("close", onClose);
    }
  });
}
