import { assertLocalHubProfile, DEFAULT_HUB_PROFILE, HubConversationProvider } from "../infrastructure/hub-conversation-provider.ts";
import { assertLocalOllamaModel, OllamaCoverageIntentSelector } from "../ollama-selector.ts";
import type { ConversationProvider } from "../ports/conversation-inference.ts";

type LocalConversationConfig =
  | Readonly<{ mode: "hub"; profile: string }>
  | Readonly<{ mode: "ollama-v05"; model: string }>;

export type LocalConversationProviderFactory = (config: LocalConversationConfig) => ConversationProvider;

function defaultLocalProvider(config: LocalConversationConfig): ConversationProvider {
  return config.mode === "hub" ? new HubConversationProvider(config.profile) : new OllamaCoverageIntentSelector(config.model);
}

export function createLocalConversationProvider(
  mode: unknown, env: NodeJS.ProcessEnv, createProvider: LocalConversationProviderFactory = defaultLocalProvider
): ConversationProvider {
  let config: LocalConversationConfig;
  if (mode === "hub") {
    const { LOCAL_AI_HUB_PROFILE: profile = DEFAULT_HUB_PROFILE } = env;
    assertLocalHubProfile(profile);
    config = { mode, profile };
  } else if (mode === "ollama-v05") {
    const model = env.OLLAMA_MODEL ?? "";
    assertLocalOllamaModel(model);
    config = { mode, model };
  } else {
    throw new Error("UNSUPPORTED_LOCAL_CONVERSATION_MODE");
  }

  const provider = createProvider(config);
  if (typeof provider?.infer !== "function") throw new Error("INCOMPATIBLE_CONVERSATION_PROVIDER");
  return provider;
}
