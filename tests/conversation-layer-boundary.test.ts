import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

test("conversation application imports only approved runtime modules", async () => {
  const sourceRoot = new URL("../src/", import.meta.url).href;
  // Review new transitive runtime dependencies before adding them to this list.
  const allowedModules = new Set([
    "contracts.ts",
    "conversation-experiment.ts",
    "conversation-intent.ts",
    "conversation-replies.ts",
    "coverage-assistant.ts",
    "coverage-conversation.ts",
    "coverage-input.ts",
    "coverage-validation.ts",
    "demo-auth/fixtures.ts",
    "ports/conversation-inference.ts",
    "record-validation.ts",
    "reply-locale.ts",
    "turn-resolution.ts",
  ]);

  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      const sourcePath = result.url.startsWith(sourceRoot) ? result.url.slice(sourceRoot.length) : undefined;
      if (sourcePath === undefined || !allowedModules.has(sourcePath)) {
        const parent = context.parentURL?.startsWith(sourceRoot)
          ? context.parentURL.slice(sourceRoot.length)
          : context.parentURL ?? "<entry point>";
        assert.fail(`${parent} imports ${sourcePath ?? result.url}, which is outside the conversation application allowlist`);
      }
      return result;
    }
  });
  try {
    await import("../src/coverage-assistant.ts");
    await import("../src/conversation-experiment.ts");
  } finally {
    hooks.deregister();
  }
});
