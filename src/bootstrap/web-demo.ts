import { ConversationExperiment } from "../conversation-experiment.ts";
import { CoverageAssistant } from "../coverage-assistant.ts";
import { CoreCoverageConversation } from "../core-coverage-conversation.ts";
import { DemoKeywordSelector } from "../demo-selector.ts";
import { DemoMemberAuth } from "../demo-auth/member-auth.ts";
import { createDemoServer, type CoreReadEvent } from "../http-server.ts";
import { CoreGatewayAdapter } from "../infrastructure/core-gateway.ts";
import { SyntheticCoreMemberAuth } from "../infrastructure/synthetic-core-member-auth.ts";
import { CoreStaffLogin, type DecodeStaffLogin } from "../infrastructure/core-staff-login.ts";
import type { CoreServiceAuth } from "../ports/core-member.ts";
import { MockTpaBackend } from "../mock-backend.ts";
import { OllamaCoverageIntentSelector } from "../ollama-selector.ts";
import { createDemoIntentSelector } from "../selector-factory.ts";
import { createLocalConversationProvider, type LocalConversationProviderFactory } from "./local-conversation.ts";

export function createWebDemoServer(
  env: NodeJS.ProcessEnv, createProvider?: LocalConversationProviderFactory,
  core?: {
    transport?: typeof fetch;
    serviceAuth?: CoreServiceAuth;
    decodeStaffLogin?: DecodeStaffLogin;
    report?: (event: CoreReadEvent) => void;
  }
) {
  if (env.TPA_BACKEND === "core") {
    if (env.NODE_ENV !== "development" || env.TPA_CORE_SYNTHETIC_DEV !== "true" || env.ENABLE_DEMO_AUTH === "true") {
      throw new Error("CORE_MODE_REJECTED");
    }
    if (!core?.serviceAuth && !core?.decodeStaffLogin) throw new Error("CORE_AUTH_CONTRACT_REQUIRED");
    const auth = new SyntheticCoreMemberAuth({
      localToken: env.TPA_CORE_LOCAL_SESSION_TOKEN ?? "",
      verifiedCardNumber: env.TPA_CORE_VERIFIED_CARD_NUMBER ?? "",
      tenantCode: env.TPA_CORE_TENANT_CODE ?? "",
      memberKey: env.TPA_CORE_MEMBER_KEY ?? "",
      tenantKey: env.TPA_CORE_TENANT_KEY ?? "",
      expiresAt: Date.parse(env.TPA_CORE_EXPIRES_AT ?? "")
    });
    const origin = env.TPA_CORE_ORIGIN ?? "";
    const serviceAuth = core.serviceAuth ?? new CoreStaffLogin(
      origin, env.TPA_CORE_STAFF_USERNAME ?? "", env.TPA_CORE_STAFF_PASSWORD ?? "",
      core.decodeStaffLogin!, core.transport
    );
    const backend = new CoreGatewayAdapter({ origin, auth, serviceAuth, transport: core.transport });
    const assistant = new CoverageAssistant(backend, new DemoKeywordSelector(), undefined, undefined, undefined,
      new CoreCoverageConversation(backend));
    return createDemoServer(assistant, true, undefined, false, undefined, { backend, report: core.report });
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
