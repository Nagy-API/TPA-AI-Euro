import assert from "node:assert/strict";
import { test } from "node:test";
import { createDemoIntentSelector } from "../src/selector-factory.ts";
import { DemoKeywordSelector } from "../src/demo-selector.ts";

test("offline fixture mode is the default even if a key happens to be set", () => {
  const selector = createDemoIntentSelector({ ANTHROPIC_API_KEY: "synthetic-key" });
  assert.ok(selector instanceof DemoKeywordSelector);
});

test("explicit fixture mode works without credentials", () => {
  assert.ok(createDemoIntentSelector({ DEMO_INTENT_MODE: "fixture" }) instanceof DemoKeywordSelector);
});

test("the legacy Claude demo is blocked even with a paid flag and fake credentials", () => {
  assert.throws(() => createDemoIntentSelector({ DEMO_INTENT_MODE: "claude", ALLOW_PAID_LLM: "true",
    ANTHROPIC_MODEL: "fake", ANTHROPIC_API_KEY: "fake" }), /LEGACY_PAID_EVALUATION_DISABLED/);
});

test("invalid mode fails before any provider is initialized", () => {
  assert.throws(() => createDemoIntentSelector({ DEMO_INTENT_MODE: "other" }), /UNSUPPORTED_INTENT_MODE/);
});
