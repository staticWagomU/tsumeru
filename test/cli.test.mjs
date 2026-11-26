import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}.mjs`, import.meta.url));
const readJSON = async (path) => JSON.parse(await readFile(path, "utf8"));
const seed = { id: "seed", sha256: "0".repeat(64) };

async function setup(context, { mode = "improve", releaseMode, container, browser = false, defaultSearch = false, pinInitial = false, ...overrides } = {}) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "tsumeru-test-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const state = join(root, "staging.json");
  await mkdir(join(repo, "src"), { recursive: true });
  await writeFile(join(repo, "package.json"), JSON.stringify({ name: "fixture", type: "module" }));
  await writeFile(join(repo, "src", "items.ts"), [
    browser ? "const delay = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));"
      : 'import { setTimeout as delay } from "node:timers/promises";',
    ...(overrides.testGeneration ? ["export function double(input: number) { return input * 2; }"] : []),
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
  const initial = git("rev-parse", "HEAD");
  if (pinInitial) {
    await writeFile(join(repo, "src/items.ts"), 'export async function listItems() { return ["changed HEAD"]; }');
    git("add", "src/items.ts");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "later version");
  }
  const head = git("rev-parse", "HEAD");
  const config = join(root, "config.json");
  const node = process.execPath;
  const canary = join(root, "host-canary");
  await writeFile(canary, "host-only test data");
  await writeFile(state, JSON.stringify(seed));
  await writeFile(config, JSON.stringify({
    scenario: "GET /items", metric: "latency in milliseconds", target: 45,
    ...(pinInitial ? { baselineCommit: initial } : {}),
    allowedFiles: ["src/items.ts"],
    checks: [{ name: "response-contract", command: [node, fixture("http"), "check"] }],
    measure: [node, fixture("http"), "measure"],
    secondaryMax: { errors: 0 },
    minImprovementPercent: 15, samples: 3, maxCandidates: 3,
    explorationTimeoutMs: 25_000, commandTimeoutMs: 5_000, finalTimeoutMs: 10_000,
    proposer: { kind: "command", command: [node, fixture("propose"), mode] },
    ...(releaseMode ? { release: { command: [node, fixture("staging"), state, fixture("http"), releaseMode], timeoutMs: 5000 } } : {}),
    ...(container ? {
      runner: container,
      checks: [
        { name: "isolation", command: ["node", "/harness/isolation.mjs", canary] },
        { name: "response-contract", command: ["node", "/harness/http.mjs", "check"] },
      ],
      measure: ["node", "/harness/http.mjs", "measure"],
      explorationTimeoutMs: 85_000, commandTimeoutMs: 10_000, finalTimeoutMs: 20_000,
    } : {}),
    ...(browser ? {
      scenario: "Click Load items and render the list",
      metric: "click to rendered list in milliseconds",
      target: 65,
      checks: [{ name: "rendered-items", command: ["node", "/harness/browser.mjs", "check"] }],
      measure: ["node", "/harness/browser.mjs", "measure"],
      secondaryMax: {}, minImprovementPercent: 10,
      explorationTimeoutMs: 120_000, commandTimeoutMs: 20_000, finalTimeoutMs: 60_000,
    } : {}),
    ...overrides,
  }));
  const runs = join(root, "runs");
  const invoke = (...args) => spawnSync(node, [cli, ...args], {
    encoding: "utf8", timeout: browser ? 660_000 : 120_000,
    env: { ...process.env, TMPDIR: root, TSUMERU_HOST_CANARY: "host-only" },
  });
  const start = () => invoke("run", "--repo", repo, "--config", config, "--out", runs,
    ...(!defaultSearch && !overrides.exploration ? ["--stop-at-target"] : []));
  return {
    async run() {
      const result = start();
      assert.equal(result.stderr, "");
      assert.ok(result.stdout, JSON.stringify(result.error));
      const summary = JSON.parse(result.stdout);
      assert.equal(git("rev-parse", "HEAD"), head);
      assert.equal(git("status", "--short"), "");
      const record = await readJSON(join(summary.output, "run.json"));
      const evidence = await readJSON(join(summary.output, "evaluation.json"));
      return { ...summary, exit: result.status, record, evidence, staging: await readJSON(state) };
    },
    async interrupt() {
      const result = start();
      assert.equal(result.signal, "SIGKILL", result.stdout + result.stderr);
      const [id] = await readdir(runs);
      const output = join(runs, id);
      assert.equal((await readJSON(join(output, "release.json"))).state, "deploying");
      assert.equal((await readJSON(state)).id, id);
      return {
        id,
        async recover(expectedState, expectedStatus = 0) {
          const recovered = invoke("recover", "--run", output, "--config", config);
          assert.equal(recovered.status, expectedStatus, recovered.stdout + recovered.stderr);
          assert.equal(JSON.parse(recovered.stdout).state, expectedState);
          assert.equal((await readJSON(join(output, "run.json"))).state, expectedState);
          return readJSON(state);
        },
        async replaceActive(deployment) {
          await writeFile(state, JSON.stringify(deployment));
        },
        async recoverWithDifferentConfig() {
          const other = join(root, "other.json");
          await writeFile(other, await readFile(config));
          return invoke("recover", "--run", output, "--config", other);
        },
        async waitForAdapter() {
          const { adapterPid } = await readJSON(join(output, "release.json"));
          const waitUntil = Date.now() + 5_000;
          while (Date.now() < waitUntil) {
            try {
              process.kill(adapterPid, 0);
            } catch (error) {
              if (error.code === "ESRCH") return;
              throw error;
            }
            await delay(50);
          }
          assert.fail("interrupted release adapter did not exit");
        },
        tryRecovery: () => invoke("recover", "--run", output, "--config", config),
      };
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
  for (const trial of [first, last]) {
    const patch = await readFile(join(result.output, trial.patchFile), "utf8");
    assert.equal(patch.match(/^-  await delay\(75\);$/gm)?.length, 1);
  }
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
  const rejected = result.record.trials[0];
  assert.match(await readFile(join(result.output, rejected.patchFile), "utf8"), /return \["apple"\]/);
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

test("recovers and confirms a healthy release after the CLI is killed", async (context) => {
  const crashed = await (await setup(context, { releaseMode: "crash-healthy" })).interrupt();
  const wrong = await crashed.recoverWithDifferentConfig();
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /same release configuration/);
  const published = await crashed.recover("published");
  assert.equal(published.id, crashed.id);
  assert.deepEqual(await crashed.recover("published"), published);
});

test("recovers an unhealthy release after the CLI is killed", async (context) => {
  const crashed = await (await setup(context, { releaseMode: "crash-busy" })).interrupt();
  const busy = crashed.tryRecovery();
  assert.equal(busy.status, 1);
  assert.match(busy.stderr, /adapter process is still running/);
  await crashed.waitForAdapter();
  assert.deepEqual(await crashed.recover("rolled-back"), seed);
  assert.deepEqual(await crashed.recover("rolled-back"), seed);
});

test("recovery never rolls back a deployment owned by another run", async (context) => {
  const crashed = await (await setup(context, { releaseMode: "crash-broken" })).interrupt();
  const foreign = { id: "another-run", sha256: "1".repeat(64) };
  await crashed.replaceActive(foreign);
  assert.deepEqual(await crashed.recover("recovery-conflict", 1), foreign);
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

test("fails closed if a configured Docker engine is unavailable", async (context) => {
  const result = await (await setup(context, {
    runner: { kind: "docker", image: "sha256:" + "0".repeat(64), socket: "/nonexistent/tsumeru.sock" },
  })).run();
  assert.equal(result.state, "insufficient-verification");
  assert.equal(result.record.trials.length, 0);
});

const dockerImage = process.env.TSUMERU_TEST_DOCKER_IMAGE;
test("evaluates candidates in Docker without host files, credentials or network", { skip: !dockerImage }, async (context) => {
  const result = await (await setup(context, {
    container: { kind: "docker", image: dockerImage, socket: process.env.TSUMERU_TEST_DOCKER_SOCKET },
  })).run();
  assert.equal(result.state, "target-verified", JSON.stringify(result.record));
  assert.equal(result.record.environment.runner.image, dockerImage);
  const commands = await readFile(join(result.output, "commands.jsonl"), "utf8");
  assert.ok(commands.split("\n").filter(Boolean).map((line) => JSON.parse(line)).some(({ name, code }) => name === "isolation" && code === 0));
});

const vmImage = process.env.TSUMERU_TEST_VM_IMAGE;
const vmArchive = process.env.TSUMERU_TEST_VM_ARCHIVE;
test("checks a real Chromium interaction on fresh exploration and final VMs", { skip: !(vmImage && vmArchive) }, async (context) => {
  const originalContext = execFileSync("docker", ["context", "show"], { encoding: "utf8" });
  const result = await (await setup(context, {
    browser: true,
    runner: { kind: "colima", image: vmImage, imageArchive: vmArchive },
  })).run();
  const leases = await readJSON(join(result.output, "vm.json"));
  const evidenceDir = process.env.TSUMERU_TEST_VM_EVIDENCE;
  if (evidenceDir) {
    await mkdir(evidenceDir, { recursive: true });
    for (const file of ["vm.json", "run.json", "evaluation.json", "commands.jsonl"]) {
      await copyFile(join(result.output, file), join(evidenceDir, file));
    }
  }
  assert.equal(result.state, "target-verified", JSON.stringify({ record: result.record, leases }));
  assert.deepEqual(result.record.trials.map(({ state }) => state), ["promoted", "verified"]);
  assert.deepEqual(leases.map(({ phase, state }) => ({ phase, state })), [
    { phase: "exploration", state: "disposed" }, { phase: "final", state: "disposed" },
  ]);
  const profiles = execFileSync("colima", ["list", "--json"], { encoding: "utf8" }).trim().split("\n").filter(Boolean)
    .map((line) => JSON.parse(line).name);
  assert.equal(new Set(leases.map(({ profile }) => profile)).size, 2);
  assert.equal(execFileSync("docker", ["context", "show"], { encoding: "utf8" }), originalContext);
  assert.ok(leases.every(({ profile, bootMs, imageLoadMs }) => !profiles.includes(profile) && bootMs > 0 && imageLoadMs > 0));
  const first = result.evidence.comparisons[0];
  const final = result.evidence.comparisons.at(-1);
  assert.equal(final.reference, result.record.base.commit);
  assert.ok(first.after[0].timingsMs.browserAndServerSetup > 0);
  context.diagnostic(JSON.stringify({ baselineMs: first.primary, finalMs: final.primary, leases }));
});

test("sweeps all areas on the newest verified parent, even when the baseline meets target", async (context) => {
  const result = await (await setup(context, {
    exploration: { areas: ["reads", "render"] }, mode: "sweep", target: 1000,
    maxCandidates: 8, explorationTimeoutMs: 60_000, releaseMode: "healthy",
  })).run();
  assert.equal(result.state, "published");
  assert.deepEqual(result.record.trials.map(t => [t.area, t.state]), [
    ["reads", "no-hypothesis"], ["render", "verified"], ["reads", "verified"],
    ["render", "no-hypothesis"], ["reads", "no-hypothesis"],
  ]);
  assert.equal(result.record.search.end, "search-exhausted");
  assert.ok(result.record.search.complete);
  assert.equal(result.staging.sha256, result.record.best.sha256);
});

test("keeps a verified improvement without publishing an incomplete sweep", async (context) => {
  const result = await (await setup(context, {
    exploration: { areas: ["reads", "render"] }, target: 1000, maxCandidates: 1, releaseMode: "healthy",
  })).run();
  assert.equal(result.state, "search-incomplete");
  assert.equal(result.reason, "candidate limit reached");
  assert.equal(result.record.trials[0].state, "verified");
  assert.notEqual(result.record.base.commit, result.record.best.commit);
  assert.deepEqual(result.staging, seed);
});


test("ordinary run keeps looking in its scenario after reaching the target", async (context) => {
  const result = await (await setup(context, { defaultSearch: true, target: 1000, explorationTimeoutMs: 60_000 })).run();
  assert.equal(result.state, "search-exhausted");
  assert.deepEqual(result.record.trials.map(t => t.state), ["verified", "verified", "no-hypothesis"]);
  assert.equal(result.record.search.areas[0].name, "GET /items");
});

const testGeneration = {
  contract: "Doubling an integer is equivalent to adding it to itself", directory: "src",
  command: [process.execPath, "--test", "--test-reporter=tap", "{test}"], framework: "node", cases: 50,
};

test("qualifies a reusable property suite and applies it to candidates and final verification", async context => {
  const result = await (await setup(context, { testGeneration })).run();
  assert.equal(result.state, "target-verified", JSON.stringify(result.record));
  const proof = await readJSON(join(result.output, "test-generation.json"));
  assert.equal(proof.state, "qualified");
  assert.deepEqual(proof.mutants.map(m => m.verdict), ["killed"]);
  const patch = await readFile(join(result.output, "best.patch"), "utf8");
  assert.ok(patch.includes(proof.path));
  assert.ok(!patch.includes("return input * 3;"));
  const log = (await readFile(join(result.output, "commands.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.equal(log.filter(entry => entry.name === "frozen-properties" && entry.commit === result.record.best.commit).length, 2);
});

test("rejects an otherwise faster change that violates a generated property", async context => {
  const result = await (await setup(context, { testGeneration, mode: "property-regression", maxCandidates: 1 })).run();
  assert.equal(result.state, "no-improvement");
  assert.equal(result.record.trials[0].reason, "generated property check failed");
});

for (const [mode, verdict] of [
  ["equivalent", "survived"], ["invalid-mutant", "invalid"], ["implementation-assertion", "invalid"], ["timeout-mutant", "timeout"],
]) {
  test("withholds adoption for " + mode, async context => {
    const result = await (await setup(context, { testGeneration, mode, commandTimeoutMs: mode === "timeout-mutant" ? 1500 : 5000 })).run();
    const proof = await readJSON(join(result.output, "test-generation.json"));
    assert.equal(result.state, "insufficient-verification");
    assert.equal(proof.mutants[0].verdict, verdict);
    assert.deepEqual(result.record.trials, []);
  });
}

test("a fuzz mismatch prevents candidate promotion and keeps a replayable case index", async context => {
  const harness = `
    const source = require("node:fs").readFileSync("src/items.ts", "utf8");
    const [seed, cases] = process.argv.slice(1).map(Number);
    const mismatch = source.split("await delay(75);").length !== 3;
    console.log(JSON.stringify({ seed, completed: mismatch ? 7 : cases, detail: mismatch ? "output differs" : undefined }));
    process.exitCode = mismatch ? 1 : 0;
  `;
  const result = await (await setup(context, {
    maxCandidates: 1, releaseMode: "healthy",
    fuzz: { command: [process.execPath, "-e", harness, "{seed}", "{cases}"], seed: 42, cases: 16 },
  })).run();
  assert.equal(result.record.trials[0].state, "rejected");
  assert.match(result.record.trials[0].reason, /seed 42, case 7/);
  assert.deepEqual(result.staging, seed);
  const records = (await readFile(join(result.output, "fuzz.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(records.map(r => [r.stage, r.status, r.completed]), [["baseline","passed",16], ["candidate","mismatch",7]]);
});

test("runs from the pinned original commit even after the checkout advances", async context => {
  const fixture = await setup(context, { pinInitial: true, target: 1000 });
  const first = await fixture.run();
  const second = await fixture.run();
  for (const run of [first, second]) {
    assert.equal(run.state, "already-at-target", run.reason);
    assert.notEqual(run.record.repositoryInfo.checkoutHead, run.record.original.commit);
    assert.equal(run.record.repositoryInfo.commit, run.record.original.commit);
  }
  assert.equal(first.record.original.commit, second.record.original.commit);
  assert.notEqual(first.record.runId, second.record.runId);
});
