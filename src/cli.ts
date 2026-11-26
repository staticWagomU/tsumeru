#!/usr/bin/env node
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { askModel } from "./author.js";
import { generateTests, type FrozenProperties } from "./properties.js";
import { proposal, settings } from "./config.js";
import type { Settings } from "./config.js";
import { deadline, Evaluation } from "./evaluate.js";
import { writeJson } from "./json.js";
import { cancelCommands } from "./process.js";
import { publish, recoverRelease } from "./release.js";
import { editCandidate, git, gitOutput, isWithin, snapshot, withSnapshot } from "./repository.js";
import type { Artifact } from "./repository.js";
import { SearchQueue } from "./search.js";
import { EvaluationVMs } from "./vm.js";

const usage = [
  "Usage: tsumeru run --repo <path> --config <file> [--goal <text>] [--target <number>] [--out <directory>] [--until-exhausted | --stop-at-target]",
  "       tsumeru tests --repo <path> --config <file> [--out <directory>]",
  "       tsumeru recover --run <run directory> --config <file>",
].join("\n");
const defaultGoal = "Reduce the configured performance metric while preserving application behavior.";
let interrupted = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    interrupted = true;
    cancelCommands();
  });
}

function assertRunning() {
  if (interrupted) throw new Error("interrupted");
}

type Attempt = {
  number: number;
  parent: string;
  area?: string;
  diagnostics: { name: string; result: string }[];
  hypothesis?: string;
  artifact?: Artifact;
  changedFiles?: string[];
  patchFile?: string;
  measurement?: { primary: number; improvementPercent: number };
  state: "no-hypothesis" | "rejected" | "promoted" | "verified" | "evaluation-error";
  reason?: string;
};

async function run({ repo, config, configFile, output, runId, goal, testsOnly }: {
  repo: string;
  config: Settings;
  configFile: string;
  output: string;
  runId: string;
  goal: string;
  testsOnly: boolean;
}) {
  const temp = await mkdtemp(join(await realpath(tmpdir()), "tsumeru-"));
  const work = join(temp, "repository");
  const vms = new EvaluationVMs(config.runner, temp, output);
  let base: Artifact | undefined;
  let best: Artifact | undefined;
  let original: Artifact | undefined;
  let properties: FrozenProperties | undefined;
  let repositoryInfo: unknown;
  let prepared = false;
  let verified: Artifact | undefined;
  let stopReason = "candidate limit reached";
  const trials: Attempt[] = [];
  const seenEdits = new Set<string>();
  const comparisons: object[] = [];
  const search = config.exploration && new SearchQueue(config.exploration.areas, config.exploration.plateauAttempts);
  let verifiedTarget = false;
  let searchEnd: string | undefined;
  let budget = deadline(config.explorationTimeoutMs);
  const save = async (state: string, reason?: string) => {
    if (base && best) {
      await writeFile(join(output, "best.patch"), await gitOutput(work, "diff", "--binary", original?.commit ?? base.commit, best.commit));
    }
    await writeJson(join(output, "evaluation.json"), { comparisons });
    await writeJson(join(output, "run.json"), {
      runId, state, reason, goal, scenario: config.scenario, metric: config.metric, target: config.target,
      policy: {
        fuzz: config.fuzz && { seed: config.fuzz.seed, cases: config.fuzz.cases },
        allowedFiles: config.allowedFiles, samples: config.samples, secondaryMax: config.secondaryMax,
        minImprovementPercent: config.minImprovementPercent, maxCandidates: config.maxCandidates,
        explorationTimeoutMs: config.explorationTimeoutMs, finalTimeoutMs: config.finalTimeoutMs,
      },
      search: search && { areas: search.areas, plateauAttempts: config.exploration?.plateauAttempts, regressionLimits: config.exploration?.regressionLimits, complete: search.complete, end: searchEnd, verifiedTarget },
      repositoryInfo, original, base, best, trials, explorationMsRemaining: budget.remaining(),
      environment: { node: process.version, platform: process.platform, arch: process.arch, runner: config.runner },
    });
    return { state, reason, output };
  };
  try {
    await save("discovering");
    const checkoutHead = await git(repo, "rev-parse", "HEAD");
    const commit = config.baselineCommit ?? checkoutHead;
    if (config.baselineCommit && await git(repo, "cat-file", "-t", commit).catch(() => undefined) !== "commit") {
      throw new Error(`baselineCommit ${commit} is not a local commit in the target repository`);
    }
    const localChanges = await git(repo, "status", "--porcelain");
    await git(temp, "clone", "--local", "--no-hardlinks", "--no-checkout", "--", repo, work);
    const files = (await git(work, "ls-tree", "-r", "--name-only", commit)).split("\n");
    const manifest = files.includes("package.json") ? z.object({ scripts: z.record(z.string(), z.string()).default({}) }).parse(
      JSON.parse(await gitOutput(work, "show", commit + ":package.json")),
    ) : undefined;
    repositoryInfo = {
      commit, checkoutHead, localChanges, scripts: Object.keys(manifest?.scripts ?? {}),
      manifests: files.filter((file) => /(?:^|\/)package\.json$/.test(file)),
      lockfiles: files.filter((file) => /(?:^|\/)(?:bun\.lockb?|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/.test(file)),
      ci: files.filter((file) => file.startsWith(".github/workflows/")),
    };
    if (!manifest || !files.some((file) => /\.[cm]?tsx?$/.test(file))) {
      return await save("insufficient-verification", "Expected a root package.json and tracked TypeScript source");
    }
    if (config.allowedFiles.some((file) => !files.includes(file))) {
      return await save("insufficient-verification", "Allowed files must be tracked at the starting commit");
    }

    original = base = best = await snapshot(work, commit, join(output, "base.tar"));
    await save("verifying-baseline");
    const runner = await vms.start("exploration");
    if (config.runner.kind === "colima") budget = deadline(config.explorationTimeoutMs);
    assertRunning();
    if (config.testGeneration) {
      await save("qualifying-tests");
      const qualified = await generateTests(config, temp, work, output, base, new Evaluation(config, temp, output, runner), budget);
      base = best = qualified.artifact;
      properties = qualified.properties;
      if (testsOnly) return await save("tests-qualified");
      await save("verifying-baseline");
    }
    const evaluator = new Evaluation(config, temp, output, runner, properties);
    const initialChecks = await evaluator.check(base, budget, "baseline");
    if (initialChecks.kind !== "passed") return await save("insufficient-verification", initialChecks.reason);
    const initial = await evaluator.paired(base, base, budget);
    comparisons.push({ stage: "baseline", ...initial });
    const initialIssue = evaluator.secondaryFailure([...initial.before, ...initial.after]);
    if (initialIssue) return await save("insufficient-verification", initialIssue);
    if (!search && initial.primary <= config.target && initial.before.every(({ primary }) => primary <= config.target)) {
      return await save("already-at-target");
    }
    prepared = true;
    let parentPrimary = initial.primary;

    for (let number = 1; number <= config.maxCandidates && budget.remaining() > 0; number += 1) {
      assertRunning();
      const area = search?.next();
      if (search && !area) {
        stopReason = "areas blocked by evaluation errors";
        break;
      }
      const parent: Artifact = best;
      await save("exploring");
      const diagnostics = await evaluator.diagnose(parent, budget);
      const prompt = JSON.stringify({
        instruction: "Inspect this source snapshot. Propose one evidence-based performance hypothesis and complete replacement contents for existing allowed files only. Do not change behavior, benchmarks, or test expectations. If no distinct hypothesis is supported, return no edits and explain why.",
        exploration: area && {
          focus: area.name, areas: search?.areas, minImprovementPercent: Math.max(config.minImprovementPercent, initial.noisePercent),
          instruction: "The target is a milestone. Inspect the current snapshot for a distinct, general improvement in the focus area that can clear the minimum for the measured workload. Return no edits with a concrete reason when the evidence does not support another such hypothesis.",
        },
        goal, scenario: config.scenario, metric: config.metric, target: config.target,
        allowedFiles: config.allowedFiles, parent: parent.commit, diagnostics,
        detectedScripts: Object.keys(manifest.scripts),
        parentMeasurement: { primary: parentPrimary },
        previousTrials: (search ? trials.filter((trial) => trial.area === area?.name || trial.parent === parent.commit) : trials.slice(-5)).map(({ number, parent, area, hypothesis, state, reason, measurement }) => ({
          number, parent, area, hypothesis, state, reason, measurement,
        })),
      });
      let entry: Omit<Attempt, "state" | "reason"> = { number, parent: parent.commit, area: area?.name, diagnostics };
      try {
        const candidate = await withSnapshot(temp, parent, (cwd) => askModel(proposal, {
          config, cwd, temp, prompt, timeoutMs: Math.min(config.commandTimeoutMs, budget.remaining()),
        }));
        entry = { ...entry, hypothesis: candidate.hypothesis };
        if (!candidate.edits.length) {
          trials.push({ ...entry, state: "no-hypothesis" });
          if (area) {
            area.stop = "no-hypothesis";
            continue;
          }
          stopReason = "distinct hypotheses exhausted";
          break;
        }
        const edits = [...candidate.edits].sort((left, right) => left.path.localeCompare(right.path));
        const editId = createHash("sha256").update(parent.commit).update(JSON.stringify(edits)).digest("hex");
        if (seenEdits.has(editId)) {
          trials.push({ ...entry, state: "rejected", reason: "duplicate edits against the same version" });
          continue;
        }
        seenEdits.add(editId);
        const applied = await editCandidate(work, parent.commit, candidate.edits, config, candidate.hypothesis);
        if (applied.kind !== "candidate" || !applied.commit) {
          trials.push({ ...entry, state: "rejected", reason: applied.reason });
          continue;
        }
        const changed = await git(work, "diff", "--name-only", parent.commit, applied.commit);
        const patchFile = `candidate-${number}.patch`;
        await git(work, "diff", "--binary", "--output", join(output, patchFile), parent.commit, applied.commit);
        const artifact = await snapshot(work, applied.commit, join(output, `candidate-${number}.tar`));
        entry = { ...entry, artifact, patchFile, changedFiles: changed.split("\n") };
        const checks = await evaluator.check(artifact, budget, "candidate");
        if (checks.kind !== "passed") {
          trials.push({ ...entry, state: "rejected", reason: checks.reason });
          continue;
        }
        const pair = await evaluator.paired(parent, artifact, budget);
        comparisons.push({ stage: "candidate", number, ...pair });
        entry.measurement = { primary: pair.primary, improvementPercent: pair.improvementPercent };
        const reason = evaluator.secondaryFailure([...pair.before, ...pair.after]) ?? evaluator.regressionFailure(pair)
          ?? (pair.improvementPercent <= Math.max(initial.noisePercent, config.minImprovementPercent) ? "improvement below noise or minimum" : undefined);
        if (reason) {
          trials.push({ ...entry, state: "rejected", reason });
          if (search && area) search.miss(area);
          continue;
        }
        if (!search && pair.primary > config.target) {
          best = artifact;
          parentPrimary = pair.primary;
          trials.push({ ...entry, state: "promoted" });
          continue;
        }

        await save("final-verification");
        const initialArtifact = base;
        const explorationRemaining = budget.remaining();
        const checked = await vms.withFinal(async (finalRunner) => {
          assertRunning();
          const finalBudget = deadline(config.finalTimeoutMs);
          const finalEvaluator = new Evaluation(config, temp, output, finalRunner, properties);
          const finalChecks = await finalEvaluator.check(artifact, finalBudget, "final");
          if (finalChecks.kind !== "passed") return { kind: "rejected", reason: finalChecks.reason } as const;
          return { kind: "measured", comparison: await finalEvaluator.paired(initialArtifact, artifact, finalBudget) } as const;
        }).finally(() => {
          if (!search && config.runner.kind === "colima") budget = deadline(explorationRemaining);
        });
        if (checked.kind === "rejected") {
          trials.push({ ...entry, state: "rejected", reason: checked.reason });
          continue;
        }
        const final = checked.comparison;
        comparisons.push({ stage: "final", number, ...final });
        const finalIssue = evaluator.secondaryFailure([...final.before, ...final.after]) ?? evaluator.regressionFailure(final);
        if (finalIssue) {
          trials.push({ ...entry, state: "rejected", reason: finalIssue });
          if (search && area) search.miss(area);
          continue;
        }
        const enough = final.improvementPercent > Math.max(initial.noisePercent, config.minImprovementPercent);
        if (search && area && !enough) {
          trials.push({ ...entry, state: "rejected", reason: "independent comparison did not confirm a cumulative improvement" });
          search.miss(area);
          continue;
        }
        best = artifact;
        parentPrimary = final.primary;
        if (search) {
          verified = artifact;
          verifiedTarget = final.primary <= config.target;
          trials.push({ ...entry, state: "verified" });
          search.advance();
          continue;
        }
        if (final.primary > config.target || !enough) {
          trials.push({ ...entry, state: "promoted", reason: "target or cumulative improvement not confirmed by final measurements" });
          continue;
        }
        trials.push({ ...entry, state: "verified" });
        verified = artifact;
        break;
      } catch (error) {
        trials.push({ ...entry, state: "evaluation-error", reason: String(error) });
        if (interrupted) break;
        if (search && area && trials.filter(t => t.parent === parent.commit && t.area === area?.name && t.state === "evaluation-error").length >= 2) {
          area.stop = "evaluation-error";
        }
      } finally {
        await writeJson(join(output, "attempts.json"), trials);
      }
    }
    await vms.close("exploration");
    if (search) {
      searchEnd = interrupted ? "interrupted" : search.complete ? search.outcome
        : budget.remaining() === 0 ? "exploration deadline reached" : stopReason;
      if (!search.complete || interrupted) return await save(interrupted ? "interrupted" : "search-incomplete", searchEnd);
      if (!verifiedTarget || !config.release) return await save(searchEnd, searchEnd);
    }
    if (verified) {
      await save("verified");
      assertRunning();
      if (!config.release) return await save("target-verified", "no release adapter configured");
      await save("publishing");
      const outcome = await publish({ config: config.release, artifact: verified, runId, output, configFile });
      return await save(outcome);
    }
    const reason = interrupted ? "interrupted" : budget.remaining() === 0 ? "exploration deadline reached" : stopReason;
    if (!interrupted && trials.length && trials.every((trial) => trial.state === "evaluation-error")) {
      return await save("verification-error", trials.at(-1)?.reason);
    }
    return await save(interrupted ? "interrupted" : best.commit === base.commit ? "no-improvement" : "target-not-met", reason);
  } catch (error) {
    return await save(interrupted ? "interrupted" : prepared ? "failed" : "insufficient-verification", String(error));
  } finally {
    await vms.close("exploration");
    await rm(temp, { recursive: true, force: true });
  }
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { repo: { type: "string" }, config: { type: "string" }, goal: { type: "string" },
      target: { type: "string" }, out: { type: "string" }, run: { type: "string" },
      "until-exhausted": { type: "boolean" }, "stop-at-target": { type: "boolean" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) return process.stdout.write(usage + "\n");
  if (positionals.length !== 1 || !values.config) throw new Error(usage);
  const command = positionals[0];
  const file = await realpath(values.config);
  if (command === "recover") {
    if (!values.run || values.repo || values.goal || values.target || values.out) throw new Error(usage);
    const { release } = settings.parse(JSON.parse(await readFile(file, "utf8")));
    if (!release) throw new Error("Recovery requires the original release configuration");
    const result = await recoverRelease(await realpath(values.run), release, file);
    process.stdout.write(JSON.stringify(result) + "\n");
    if (!["published", "rolled-back", "release-failed"].includes(result.state)) process.exitCode = 1;
    return;
  }
  if (!["run", "tests"].includes(command!) || !values.repo || values.run) throw new Error(usage);

  const working = await realpath(values.repo);
  const repo = await realpath(await git(working, "rev-parse", "--show-toplevel"));
  if (isWithin(repo, file)) throw new Error("Use a trusted configuration file outside the target repository");
  const raw: unknown = JSON.parse(await readFile(file, "utf8"));
  const config = settings.parse(raw);
  if (command === "tests" && !config.testGeneration) throw new Error("tests requires testGeneration configuration");
  if (values["until-exhausted"] && values["stop-at-target"]) throw new Error("Choose one stopping mode");
  if (values["stop-at-target"] && config.exploration) throw new Error("--stop-at-target cannot override configured search areas or regression limits");
  if (!values["stop-at-target"]) config.exploration ??= { areas: [config.scenario], plateauAttempts: 3, regressionLimits: {} };
  if (values.target !== undefined) config.target = z.coerce.number().positive().parse(values.target);
  const outputRoot = resolve(values.out ?? join(homedir(), ".ai", "tsumeru", "runs"));
  if (isWithin(repo, outputRoot)) throw new Error("Use an output directory outside the target repository");
  await mkdir(outputRoot, { recursive: true, mode: 0o700 });
  const outputParent = await realpath(outputRoot);
  if (isWithin(repo, outputParent)) throw new Error("Use an output directory outside the target repository");
  const runId = randomUUID();
  const output = join(outputParent, runId);
  await mkdir(output, { mode: 0o700 });
  const result = await run({ repo, config, configFile: file, output, runId, testsOnly: command === "tests", goal: values.goal ?? defaultGoal });
  process.stdout.write(JSON.stringify(result) + "\n");
  const success = ["tests-qualified", "published", "target-verified", "already-at-target", "search-exhausted", "search-plateau"];
  if (!success.includes(result.state)) process.exitCode = interrupted ? 130 : 1;
}

main().catch((error: unknown) => {
  process.stderr.write(String(error) + "\n");
  process.exitCode = 1;
});
