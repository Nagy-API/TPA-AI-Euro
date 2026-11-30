import { ConversationExperiment } from "../conversation-experiment.ts";
import { CoverageAssistant } from "../coverage-assistant.ts";
import { DemoMemberAuth } from "../demo-auth/member-auth.ts";
import { createDemoServer } from "../http-server.ts";
import { MockTpaBackend } from "../mock-backend.ts";
import { OllamaCoverageIntentSelector } from "../ollama-selector.ts";
import { createDemoIntentSelector } from "../selector-factory.ts";
import { createLocalConversationProvider, type LocalConversationProviderFactory } from "./local-conversation.ts";

export function createWebDemoServer(env: NodeJS.ProcessEnv, createProvider?: LocalConversationProviderFactory) {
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
