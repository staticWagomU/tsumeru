import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}.mjs`, import.meta.url));
const readJSON = async (path) => JSON.parse(await readFile(path, "utf8"));
const seed = { id: "seed", sha256: "0".repeat(64) };

async function setup(context, { mode = "improve", releaseMode, ...overrides } = {}) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "tsumeru-test-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const state = join(root, "staging.json");
  await mkdir(join(repo, "src"), { recursive: true });
  await writeFile(join(repo, "package.json"), JSON.stringify({ name: "fixture", type: "module" }));
  await writeFile(join(repo, "src", "items.ts"), [
    'import { setTimeout as delay } from "node:timers/promises";',
    "export async function listItems(): Promise<string[]> {",
    "  await delay(75);",
    "  await delay(75);",
    '  return ["apple", "banana"];',
    "}",
    "",
  ].join("\n"));
  const git = (...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: repo }).toString().trim();
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "initial");
  const head = git("rev-parse", "HEAD");
  const config = join(root, "config.json");
  const node = process.execPath;
  await writeFile(state, JSON.stringify(seed));
  await writeFile(config, JSON.stringify({
    scenario: "GET /items", metric: "latency in milliseconds", target: 45,
    allowedFiles: ["src/items.ts"],
    checks: [{ name: "response-contract", command: [node, fixture("http"), "check"] }],
    measure: [node, fixture("http"), "measure"],
    secondaryMax: { errors: 0 },
    minImprovementPercent: 15, samples: 3, maxCandidates: 3,
    explorationTimeoutMs: 25_000, commandTimeoutMs: 5_000, finalTimeoutMs: 10_000,
    proposer: { kind: "command", command: [node, fixture("propose"), mode] },
    ...(releaseMode ? { release: { command: [node, fixture("staging"), state, fixture("http"), releaseMode], timeoutMs: 5000 } } : {}),
    ...overrides,
  }));
  return {
    async run() {
      const result = spawnSync(node, [cli, "run", "--repo", repo, "--config", config, "--out", join(root, "runs")], { encoding: "utf8", timeout: 45_000 });
      assert.equal(result.stderr, "");
      assert.ok(result.stdout, JSON.stringify(result.error));
      const summary = JSON.parse(result.stdout);
      assert.equal(git("rev-parse", "HEAD"), head);
      assert.equal(git("status", "--short"), "");
      const record = await readJSON(join(summary.output, "run.json"));
      const evidence = await readJSON(join(summary.output, "evaluation.json"));
      return { ...summary, exit: result.status, record, evidence, staging: await readJSON(state) };
    },
  };
}

test("stacks two measured improvements and publishes the exact verified snapshot", async (context) => {
  const result = await (await setup(context, { releaseMode: "healthy" })).run();
  assert.equal(result.state, "published", JSON.stringify(result.record.trials));
  assert.equal(result.exit, 0);
  const [first, last] = result.record.trials;
  assert.equal(first.state, "promoted");
  assert.equal(last.state, "verified");
  assert.equal(last.parent, first.artifact.commit);
  assert.equal(result.evidence.comparisons.at(-1).reference, result.record.base.commit);
  assert.equal(result.staging.sha256, result.record.best.sha256);
  assert.deepEqual(result.staging, (await readJSON(join(result.output, "release.json"))).current);
  assert.match(await readFile(join(result.output, "best.patch"), "utf8"), /-  await delay\(75\);/);
});

test("preserves the first improvement when the search budget ends below target", async (context) => {
  const result = await (await setup(context, { maxCandidates: 1, releaseMode: "healthy" })).run();
  assert.equal(result.state, "target-not-met");
  assert.equal(result.exit, 1);
  assert.notEqual(result.record.best.commit, result.record.base.commit);
  assert.deepEqual(result.staging, seed);
});

test("rejects a faster candidate with an incomplete API response", async (context) => {
  const result = await (await setup(context, { mode: "invalid", maxCandidates: 1 })).run();
  assert.equal(result.state, "no-improvement");
  assert.match(result.record.trials[0].reason, /response-contract/);
  assert.equal(result.record.best.commit, result.record.base.commit);
});

test("rejects a change with no measurable performance gain", async (context) => {
  const result = await (await setup(context, { mode: "neutral", maxCandidates: 1 })).run();
  assert.equal(result.state, "no-improvement");
  assert.match(result.record.trials[0].reason, /below noise or minimum/);
});

test("passes the current version's measurement and rejected hypotheses to the next proposer", async (context) => {
  const result = await (await setup(context, { mode: "learn-from-rejection" })).run();
  assert.equal(result.state, "target-verified", JSON.stringify(result.record.trials));
  assert.deepEqual(result.record.trials.map(({ state }) => state), ["rejected", "promoted", "verified"]);
});

test("rejects edits beyond the allowlist", async (context) => {
  const result = await (await setup(context, { mode: "unauthorized", maxCandidates: 1 })).run();
  assert.equal(result.state, "no-improvement");
  assert.match(result.record.trials[0].reason, /unauthorized/);
});

test("restores the previous deployment if staging health fails", async (context) => {
  const result = await (await setup(context, { releaseMode: "broken-health" })).run();
  assert.equal(result.state, "rolled-back");
  assert.deepEqual(result.staging, seed);
  const release = await readJSON(join(result.output, "release.json"));
  assert.equal(release.state, "rolled-back");
  assert.deepEqual(release.previous, seed);
});

test("fails closed when a required baseline check cannot pass", async (context) => {
  const result = await (await setup(context, {
    checks: [{ name: "broken-baseline", command: [process.execPath, "-e", "process.exit(1)"] }],
    releaseMode: "healthy",
  })).run();
  assert.equal(result.state, "insufficient-verification");
  assert.equal(result.exit, 1);
  assert.equal(result.record.trials.length, 0);
  assert.deepEqual(result.staging, seed);
});

test("stops before proposing anything if the initial version meets the target", async (context) => {
  const result = await (await setup(context, { target: 1000, releaseMode: "healthy" })).run();
  assert.equal(result.state, "already-at-target");
  assert.equal(result.exit, 0);
  assert.equal(result.record.trials.length, 0);
  assert.deepEqual(result.staging, seed);
});
