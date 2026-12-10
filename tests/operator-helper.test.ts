import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const helper = join(repositoryRoot, "scripts", "operator", "run-conversation-smoke.ps1");
const probe = process.platform === "win32" ? spawnSync("pwsh", ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.Major"], { encoding: "utf8" }) : undefined;
const skip = !(probe && probe.status === 0 && Number(probe.stdout.trim()) >= 7) && "PowerShell 7 on Windows is required";

type Run = { status: number | null; stdout: string; stderr: string };

function workspace(t: TestContext): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "care-plus-helper-")));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

const args = (...extra: string[]) => ["-NoProfile", "-File", helper, "-SelfTest", ...extra];
function runHelper(extra: string[], env = process.env): Run {
  const result = spawnSync("pwsh", args(...extra), { encoding: "utf8", env });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}
function runHelperAsync(extra: string[]): Promise<Run> {
  return new Promise((done) => {
    const child = spawn("pwsh", args(...extra), { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("close", (status) => done({ status, stdout, stderr }));
  });
}
const lines = (path: string) => readFileSync(path, "utf8").trimEnd().split("\n");
const MOJIBAKE = new RegExp("[" + String.fromCharCode(0x2500) + "-" + String.fromCharCode(0x257f) + "]");

test("the helper captures Arabic NDJSON as UTF-8 without a BOM and accepts only a verified summary", { skip }, (t) => {
  const result = join(workspace(t), "result.ndjson");
  const run = runHelper(["-ResultPath", result]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^ACCEPTED: /mu);
  const bytes = readFileSync(result);
  assert.notEqual(bytes[0], 0xef);
  assert.ok(bytes.includes(Buffer.from("الرنين", "utf8")));
  assert.ok(!MOJIBAKE.test(bytes.toString("utf8")));
  const events = lines(result).map((line) => JSON.parse(line));
  assert.equal(events.at(-1).event, "summary");
  assert.equal(events.at(-1).pass, true);
});

test("an existing result is never overwritten and nothing is dispatched", { skip }, (t) => {
  const result = join(workspace(t), "existing.ndjson");
  writeFileSync(result, "historical result\n");
  const run = runHelper(["-ResultPath", result]);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /RESULT_FILE_EXISTS_OR_UNAVAILABLE/u);
  assert.equal(readFileSync(result, "utf8"), "historical result\n");
  assert.ok(!run.stdout.includes('"event":"run"'), "the benchmark was never started");
});

test("concurrent executions cannot overwrite or mix one result file", { skip }, async (t) => {
  const result = join(workspace(t), "race.ndjson");
  const runs = await Promise.all(Array.from({ length: 4 }, () => runHelperAsync(["-ResultPath", result])));
  const winners = runs.filter(({ status }) => status === 0);
  assert.equal(winners.length, 1, JSON.stringify(runs.map(({ status, stderr }) => [status, stderr.slice(0, 80)])));
  for (const loser of runs.filter(({ status }) => status !== 0)) {
    assert.equal(loser.status, 2);
    assert.match(loser.stderr, /RESULT_FILE_EXISTS_OR_UNAVAILABLE/u);
    assert.ok(!loser.stdout.includes('"event":"run"'), "a losing process never started the benchmark");
  }
  const events = lines(result).map((line) => JSON.parse(line));
  assert.equal(events.filter(({ event }) => event === "run").length, 1);
  assert.equal(events.filter(({ event }) => event === "summary").length, 1);
  assert.deepEqual(events.filter(({ event }) => event === "inference").map(({ attemptId }) => attemptId), [1, 2, 3, 4]);
  assert.equal(new Set(events.map(({ runId }) => runId)).size, 1);
});

test("a failing child keeps its partial evidence, propagates its status and is never accepted", { skip }, (t) => {
  const result = join(workspace(t), "partial.ndjson");
  const run = runHelper(["-ResultPath", result, "-SelfTestMode", "partial-failure"]);
  assert.equal(run.status, 7);
  assert.match(run.stderr, /NOT ACCEPTED/u);
  assert.doesNotMatch(run.stdout, /^ACCEPTED: /mu);
  assert.deepEqual(JSON.parse(lines(result)[0]), { event: "partial", value: "الرنين" });
});

test("the helper refuses explicit or inherited raw-evidence configuration before creating results", { skip }, (t) => {
  const base = workspace(t);
  const result = join(base, "sanitized.ndjson");
  const raw = join(base, "raw.jsonl");
  const fresh = { ...process.env, CARE_PLUS_DIAGNOSTIC_EVIDENCE_SHA256: undefined };
  for (const [extra, env] of [
    [["-DiagnosticEvidencePath", raw], fresh],
    [[], { ...fresh, CARE_PLUS_DIAGNOSTIC_EVIDENCE_SHA256: "legacy-hash" }],
  ] as const) {
    const refused = runHelper(["-ResultPath", result, ...extra], env);
    assert.equal(refused.status, 3, refused.stderr);
    assert.match(refused.stderr, /^REFUSED: DIAGNOSTIC_EVIDENCE_DISABLED:/mu);
    assert.equal(refused.stdout, "");
    assert.ok(!existsSync(result) && !existsSync(raw));
  }
});

test("secrets and console settings are cleaned up, and the paid flag is left off", { skip }, (t) => {
  const result = join(workspace(t), "environment.ndjson");
  const script = [
    "$before = [Console]::OutputEncoding.CodePage",
    "$env:ALLOW_PAID_LLM = 'true'",
    "& '" + helper + "' -SelfTest -SelfTestMode sensitive-environment -ResultPath '" + result + "' | Out-Null",
    "$leftover = @('CARE_PLUS_PILOT_SHA256','CARE_PLUS_APPROVAL_SHA256','CARE_PLUS_EVAL_MODEL','ANTHROPIC_WORKSPACE_ID','ANTHROPIC_API_KEY','CARE_PLUS_DIAGNOSTIC_EVIDENCE_SHA256') | Where-Object { Test-Path \"Env:$_\" }",
    "\"leftover=$($leftover -join ',')\"",
    "\"paid=$env:ALLOW_PAID_LLM\"",
    "\"encodingRestored=$($before -eq [Console]::OutputEncoding.CodePage)\"",
    "\"location=$((Get-Location).Path)\""
  ].join("; ");
  const run = spawnSync("pwsh", ["-NoProfile", "-Command", script], { encoding: "utf8", cwd: tmpdir() });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^leftover=$/mu);
  assert.match(run.stdout, /^paid=false$/mu);
  assert.match(run.stdout, /^encodingRestored=True$/mu);
  assert.ok(run.stdout.includes("location=" + realpathSync(tmpdir())) || run.stdout.toLowerCase().includes("location=" + tmpdir().toLowerCase()));
});

test("a pilot listed as closed is refused, so a superseded pilot cannot keep spending", { skip }, (t) => {
  const run = runHelper(["-ResultPath", join(workspace(t), "unused.ndjson"), "-SelfTestMode", "closed-pilot"]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /SELFTEST OK: a closed pilot is refused/u);
});

test("the real-run path refuses a closed pilot and a missing approval before any prompt, file or dispatch", { skip }, (t) => {
  const base = workspace(t);
  const pilot = join(base, "pilot");
  mkdirSync(pilot);
  writeFileSync(join(pilot, "pilot.json"), "{}");
  const hash = spawnSync("pwsh", ["-NoProfile", "-Command", "(Get-FileHash -Algorithm SHA256 -LiteralPath '" + join(pilot, "pilot.json") + "').Hash.ToLowerInvariant()"],
    { encoding: "utf8" }).stdout.trim();
  const closed = join(base, "closed-pilots.txt");
  writeFileSync(closed, "# superseded\n" + hash + " # original pilot\n");
  const result = join(base, "real.ndjson");
  const real = (extra: string[]) => spawnSync("pwsh", ["-NoProfile", "-File", helper, "-Pilot", pilot, "-ResultPath", result, "-ClosedPilotsFile", closed, ...extra],
    { encoding: "utf8", input: "" });
  const refusedClosed = real([]);
  assert.equal(refusedClosed.status, 2);
  assert.match(refusedClosed.stderr, /PILOT_CLOSED/u);
  writeFileSync(closed, "# nothing closed\n");
  const refusedMissing = real([]);
  assert.equal(refusedMissing.status, 2);
  assert.match(refusedMissing.stderr, /Approval file not found/u);
  assert.ok(!existsSync(result));
});

test("the helper refuses to run from a copy outside the repository checkout", { skip }, (t) => {
  const base = workspace(t);
  const copy = join(base, "run-conversation-smoke.ps1");
  writeFileSync(copy, readFileSync(helper));
  const run = spawnSync("pwsh", ["-NoProfile", "-File", copy, "-SelfTest", "-ResultPath", join(base, "result.ndjson")], { encoding: "utf8" });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /HELPER_NOT_IN_REPOSITORY/u);
  assert.ok(!existsSync(join(base, "result.ndjson")));
  assert.ok(!run.stdout.includes('"event":"run"'));
});
