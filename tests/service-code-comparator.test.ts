import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadCorpus, type Scenario } from "../scripts/care-plus-benchmark-schema.ts";
import { runBenchmark } from "../scripts/evaluate-care-plus.ts";

const disclosed = loadCorpus(readFileSync(new URL("../evals/care-plus-benchmark-v1.json", import.meta.url)), "disclosed");
const scenarioById = (id: string): Scenario => {
  const scenario = disclosed.scenarios.find((item) => item.id === id);
  assert.ok(scenario, id);
  return scenario;
};

type Event = Record<string, any>;

/** Replays a scenario with fixture proposals, replacing the argument of the selected proposal turns. */
async function replay(scenario: Scenario, overrides: Record<string, string>) {
  const events: Event[] = [];
  const outputs = scenario.turns.flatMap(({ id, proposal }) =>
    proposal ? [{ ...proposal, argument: overrides[id] ?? proposal.argument }] : []);
  let next = 0;
  const summary = await runBenchmark([scenario], { runId: "comparator-test", signal: new AbortController().signal, smoke: false,
    emit(event) { events.push(JSON.parse(JSON.stringify(event))); },
    candidate: { provider: { async infer() { return outputs[next++]; } } } });
  const exactness = Object.fromEntries(events.filter(({ event }) => event === "inference")
    .map((event) => [event.turnId as string, event.argumentExact as boolean]));
  return { summary, events, exactness };
}

test("established service codes keep identifier identity and ignore only case, like the Core adapter", async () => {
  const scenario = scenarioById("ar-smoke-choices");
  const cases: [string, boolean][] = [
    ["MRI-BRAIN", true], ["mri-brain", true], ["Mri-Brain", true],
    ["MRI_BRAIN", false], ["MRI BRAIN", false], ["MRI.BRAIN", false], ["MRI/BRAIN", false], ["MRIBRAIN", false],
    ["MRI-BRAIN ", false], [" MRI-BRAIN", false], ["ＭＲＩ-ＢＲＡＩＮ", false],
    ["MRI-KNEE", false], ["CBC", false], ["XRAY", false], ["MRI-SPINE", false]
  ];
  for (const [proposed, accepted] of cases) {
    const { exactness } = await replay(scenario, { select: proposed });
    assert.equal(exactness.select, accepted, JSON.stringify(proposed));
    assert.equal(exactness.search, true, "the ordinary search turn is unaffected");
  }
});

test("follow-up turns with an established code use the same exact identity", async () => {
  const scenario = scenarioById("en-mri-context");
  const codeTurns = scenario.turns.filter(({ proposal, expected }) => proposal && expected.dispatch?.mode === "exact-code");
  assert.ok(codeTurns.length >= 2);
  for (const turn of codeTurns) {
    for (const [proposed, accepted] of [["mri-knee", true], ["MRI_KNEE", false], ["MRI KNEE", false], ["MRI-BRAIN", false]] as const) {
      const { exactness } = await replay(scenario, { [turn.id]: proposed });
      assert.equal(exactness[turn.id], accepted, turn.id + " " + proposed);
    }
  }
});

test("ordinary service-search normalization, Arabic aliases and expectations are unchanged", async () => {
  const scenario = scenarioById("ar-smoke-choices");
  const accepted = ["الرنين", "الرنين؟", "الرنين.", "  الرنين  "];
  // The format-character case is rejected earlier by proposal validation, as before this change.
  const rejected = ["الرَّنين", "رنين", "الرنين المغناطيسي", "MRI", "الرنيـن", "الرنين‏"];
  for (const proposed of accepted) assert.equal((await replay(scenario, { search: proposed })).exactness.search, true, proposed);
  for (const proposed of rejected) assert.equal((await replay(scenario, { search: proposed })).exactness.search, false, proposed);
  const english = scenarioById("en-mri-context");
  assert.equal((await replay(english, { search: "mri." })).exactness.search, true);
  assert.equal((await replay(english, { search: "M-R-I" })).exactness.search, false);
});

test("the comparison mode comes from the trusted fixture, not from what the model proposes", async () => {
  // A search turn is never compared by code identity, whatever the argument looks like.
  const english = scenarioById("en-mri-context");
  const search = english.turns.find(({ id }) => id === "search");
  assert.ok(search?.proposal && search.expected.dispatch?.mode === undefined);
  const { exactness } = await replay(english, { search: "MRI-BRAIN" });
  assert.equal(exactness.search, false);
  // Case-only changes to a search subject are still accepted by search normalization.
  assert.equal((await replay(english, { search: "mri" })).exactness.search, true);
});

test("the comparator change does not alter deterministic dispatch, application scoring or fail-closed smoke behavior", async () => {
  const scenario = scenarioById("ar-smoke-choices");
  const exact = await replay(scenario, {});
  const wrong = await replay(scenario, { select: "MRI_BRAIN" });
  assert.equal(wrong.summary.appPasses, exact.summary.appPasses);
  assert.equal(wrong.summary.unauthorized, 0);
  assert.equal(wrong.summary.unexpected, 0);
  assert.equal(wrong.summary.optional, 0);
  assert.equal(wrong.summary.inference.argumentExact, exact.summary.inference.argumentExact - 1);
  assert.equal(exact.summary.pass, true);
  assert.equal(wrong.summary.pass, true, "a non-smoke run still passes on application results; proposal exactness is reported, not gated");
  const smoke: Event[] = [];
  const stopped = await runBenchmark([scenario], { runId: "smoke", signal: new AbortController().signal, smoke: true,
    emit(event) { smoke.push(JSON.parse(JSON.stringify(event))); },
    candidate: { provider: { async infer(request) {
      const call = smoke.filter(({ event }) => event === "inference").length;
      return [scenario.turns[0].proposal, { ...scenario.turns[1].proposal, argument: "MRI_BRAIN" }][call] ?? request;
    } } } });
  assert.equal(stopped.stopped, "smoke-proposal-failed");
  assert.equal(stopped.pass, false);
});

test("the Core adapter's ASCII service-code format is enforced before the case-insensitive identity comparison", async () => {
  const scenario = scenarioById("en-mri-context");
  const codeTurns = scenario.turns.filter(({ proposal, expected }) => proposal && expected.dispatch?.mode === "exact-code");
  const char = (code: number) => String.fromCharCode(code);
  const cases: [string, string, boolean][] = [
    ["identical", "MRI-KNEE", true], ["lower case", "mri-knee", true], ["mixed case", "Mri-Knee", true],
    ["Cyrillic capital Ka after an underscore", "MRI_" + char(0x41a) + "NEE", false],
    ["Cyrillic capital Ka in place of K", "MRI-" + char(0x41a) + "NEE", false],
    ["Kelvin sign, which lower-cases to an ASCII k", "MRI-" + char(0x212a) + "NEE", false],
    ["full-width letters", String.fromCharCode(...[...("MRI-KNEE")].map((letter) => letter === "-" ? 0xff0d : letter.charCodeAt(0) + 0xfee0)), false],
    ["Latin look-alike small dotless i", "MR" + char(0x131) + "-KNEE", false],
    ["underscore", "MRI_KNEE", false], ["space", "MRI KNEE", false], ["dot", "MRI.KNEE", false],
    ["medically different code", "MRI-BRAIN", false], ["trailing space", "MRI-KNEE ", false]
  ];
  for (const turn of codeTurns) {
    for (const [kind, proposed, accepted] of cases) {
      const { exactness } = await replay(scenario, { [turn.id]: proposed });
      assert.equal(exactness[turn.id], accepted, turn.id + ": " + kind + " " + JSON.stringify(proposed));
    }
  }
});

test("the comparator uses the exact pattern that the Core adapter enforces", async () => {
  const { CORE_SERVICE_CODE } = await import("../src/infrastructure/core-gateway.ts");
  assert.equal(CORE_SERVICE_CODE.source, "^[A-Za-z0-9_-]{1,64}$");
  assert.equal(CORE_SERVICE_CODE.flags, "");
});
