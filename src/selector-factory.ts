import type { CoverageIntentSelector } from "./contracts.ts";
import { DemoKeywordSelector } from "./demo-selector.ts";
import { OllamaCoverageIntentSelector } from "./ollama-selector.ts";

/** The local demo defaults to fixtures and only permits local inference. */
export function createDemoIntentSelector(env: Record<string, string | undefined>): CoverageIntentSelector {
  const mode = env.DEMO_INTENT_MODE ?? "fixture";
  if (mode === "fixture") return new DemoKeywordSelector();
  if (mode === "ollama") return new OllamaCoverageIntentSelector(env.OLLAMA_MODEL ?? "");
  if (mode === "claude") throw new Error("LEGACY_PAID_EVALUATION_DISABLED");
  throw new Error("UNSUPPORTED_INTENT_MODE");
}
