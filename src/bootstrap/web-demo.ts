import { ConversationExperiment } from "../conversation-experiment.ts";
import { CoverageAssistant } from "../coverage-assistant.ts";
import { CoreCoverageConversation } from "../core-coverage-conversation.ts";
import { DemoKeywordSelector } from "../demo-selector.ts";
import { DemoMemberAuth } from "../demo-auth/member-auth.ts";
import { createDemoServer, type CoreDiagnosticEvent, type CoreReadEvent } from "../http-server.ts";
import { CoreGatewayAdapter } from "../infrastructure/core-gateway.ts";
import { CoreMemberOtpAuth } from "../infrastructure/core-member-otp.ts";
import { CoreStaffLogin } from "../infrastructure/core-staff-login.ts";
import { coreOrigin } from "../infrastructure/core-http.ts";
import { createWindowsOtpDelivery, type DeliverOperatorOtp } from "../infrastructure/core-operator-otp.ts";
import { coreDiagnosticEvent, CoreReadError, type CoreServiceAuth } from "../ports/core-member.ts";
import { MockTpaBackend } from "../mock-backend.ts";
import { OllamaCoverageIntentSelector } from "../ollama-selector.ts";
import { createDemoIntentSelector } from "../selector-factory.ts";
import { createLocalConversationProvider, type LocalConversationProviderFactory } from "./local-conversation.ts";

export function createWebDemoServer(
  env: NodeJS.ProcessEnv, createProvider?: LocalConversationProviderFactory,
  core?: {
    transport?: typeof fetch;
    serviceAuth?: CoreServiceAuth;
    deliverOperatorOtp?: DeliverOperatorOtp;
    report?: (event: CoreReadEvent) => void;
    reportDiagnostic?: (event: CoreDiagnosticEvent) => void;
  }
) {
  if (env.TPA_BACKEND === "core") {
    if (env.NODE_ENV !== "development" || env.TPA_CORE_SYNTHETIC_DEV !== "true" || env.ENABLE_DEMO_AUTH === "true") {
      throw new Error("CORE_MODE_REJECTED");
    }
    const origin = coreOrigin(env.TPA_CORE_ORIGIN ?? "");
    const url = new URL(origin);
    if (url.protocol === "http:" && url.hostname !== "127.0.0.1" && env.TPA_CORE_ALLOW_LAN_HTTP !== "true") {
      throw new Error("CORE_MODE_REJECTED");
    }
    const deliverOperatorOtp = env.TPA_CORE_OPERATOR_OTP_PREVIEW === "true" ?
      core?.deliverOperatorOtp ?? createWindowsOtpDelivery(() => {
        try { core?.report?.({ operation: "otp-request", code: "CORE_AUTH_UNAVAILABLE" }); } catch { /* Diagnostic only. */ }
        try {
          core?.reportDiagnostic?.({
            operation: "otp-request",
            step: "otp-preview",
            code: "CORE_AUTH_UNAVAILABLE",
            upstreamStatus: null,
            elapsedMs: 0,
            reason: "subprocess-error"
          });
        } catch { /* Diagnostic only. */ }
      }) : undefined;
    const auth = new CoreMemberOtpAuth(
      origin, env.TPA_CORE_SYNTHETIC_MEMBERS ?? "", core?.transport, deliverOperatorOtp
    );
    const serviceAuth = core?.serviceAuth ?? new CoreStaffLogin(
      origin, env.TPA_CORE_STAFF_USERNAME ?? "", env.TPA_CORE_STAFF_PASSWORD ?? "", core?.transport
    );
    const backend = new CoreGatewayAdapter({
      origin, auth, serviceAuth, transport: core?.transport,
      optionalCapabilities: {
        nearestProviders: env.TPA_CORE_ENABLE_NEAREST_PROVIDERS === "true",
        claimLookup: env.TPA_CORE_ENABLE_CLAIM_LOOKUP === "true"
      }
    });
    const conversation = new CoreCoverageConversation(backend, (code, error, startedAt) => {
      const reportable = code === "CORE_UNAVAILABLE" || code === "CORE_AUTH_UNAVAILABLE" ||
        code === "INVALID_CORE_RESPONSE" || code === "CORE_TIMEOUT" || code === "CORE_AUTH_RATE_LIMITED";
      if (reportable) {
        try { core?.report?.({ operation: "chat", code }); } catch { /* Diagnostic only. */ }
      }
      if (reportable || code === "VERIFICATION_REQUIRED" && error instanceof CoreReadError && error.diagnostic !== undefined) {
        try {
          core?.reportDiagnostic?.(coreDiagnosticEvent("chat", "service-lookup", error, startedAt, code));
        } catch { /* Diagnostic only. */ }
      }
    });
    const assistant = new CoverageAssistant(backend, new DemoKeywordSelector(), undefined, undefined, undefined, conversation);
    return createDemoServer(assistant, true, undefined, false, undefined, {
      backend, otp: auth, clearConversation: (session) => conversation.clear(session),
      report: core?.report, reportDiagnostic: core?.reportDiagnostic
    });
  }
  if (env.TPA_BACKEND !== undefined && env.TPA_BACKEND !== "mock") throw new Error("UNSUPPORTED_TPA_BACKEND");
  if (env.NODE_ENV === "production" || env.ENABLE_DEMO_AUTH !== "true") {
    throw new Error("Refusing to start: fake authentication may run only with ENABLE_DEMO_AUTH=true and NODE_ENV!=production");
  }
  const authMode = env.DEMO_AUTH_MODE ?? "verified";
  if (authMode !== "verified" && authMode !== "legacy") throw new Error("UNSUPPORTED_DEMO_AUTH_MODE");
  const intentMode = env.DEMO_INTENT_MODE ?? "fixture";
  const experimentalMode = intentMode === "hub" || intentMode === "ollama-v05" ? intentMode : undefined;
  if (authMode === "verified" && intentMode !== "fixture" && intentMode !== "ollama" && !experimentalMode) {
    throw new Error("VERIFIED_DEMO_REQUIRES_OFFLINE_SELECTOR");
  }
  if (intentMode === "ollama" && authMode !== "verified") throw new Error("OLLAMA_REQUIRES_VERIFIED_DEMO");
  if (experimentalMode && authMode !== "verified") throw new Error("CONVERSATION_REQUIRES_VERIFIED_DEMO");

  const memberAuth = authMode === "verified" ? new DemoMemberAuth() : undefined;
  const selector = createDemoIntentSelector({ ...env, DEMO_INTENT_MODE: experimentalMode ? "fixture" : intentMode });
  const interpreter = selector instanceof OllamaCoverageIntentSelector ? selector : undefined;
  const experiment = experimentalMode
    ? new ConversationExperiment(createLocalConversationProvider(experimentalMode, env, createProvider))
    : undefined;
  const assistant = new CoverageAssistant(new MockTpaBackend(memberAuth), selector, memberAuth, interpreter, experiment);
  return createDemoServer(assistant, true, memberAuth, experimentalMode ?? (intentMode === "ollama"));
}
