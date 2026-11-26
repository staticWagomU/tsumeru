import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { judgeFuzz } from "./fuzz.js";
import { measurement } from "./config.js";
import type { Measurement, Settings } from "./config.js";
import { passedProperties, type FrozenProperties } from "./properties.js";
import { requireSuccess } from "./process.js";
import type { Artifact } from "./repository.js";
import { runEvaluation } from "./runner.js";
import type { RuntimeRunner } from "./runner.js";

const median = (samples: number[]) => {
  const sorted = [...samples].sort((a, b) => a - b);
  const low = sorted[Math.floor((sorted.length - 1) / 2)];
  const high = sorted[Math.floor(sorted.length / 2)];
  if (low === undefined || high === undefined) throw new Error("No measurements");
  return low + (high - low) / 2;
};

export const primaryMedian = (samples: Measurement[]) => median(samples.map(({ primary }) => primary));
const change = (before: Measurement, after: Measurement) => (1 - after.primary / before.primary) * 100;

export type Deadline = { remaining: () => number };
export const deadline = (ms: number): Deadline => {
  const expires = performance.now() + ms;
  return { remaining: () => Math.max(0, Math.floor(expires - performance.now())) };
};

export class Evaluation {
  constructor(private config: Settings, private temp: string, private output: string, private runner: RuntimeRunner, private properties?: FrozenProperties) {}

  async runTask({ name, command, artifact, budget }: {
    name: string;
    command: [string, ...string[]];
    artifact: Artifact;
    budget: Deadline;
  }) {
    const result = await runEvaluation({
      runner: this.runner, temp: this.temp, artifact, command,
      timeoutMs: Math.min(budget.remaining(), this.config.commandTimeoutMs),
    });
    const entry = { name, commit: artifact.commit, ...result, stdout: result.stdout.toString("utf8") };
    await appendFile(join(this.output, "commands.jsonl"), JSON.stringify(entry) + "\n");
    return result;
  }

  async check(artifact: Artifact, budget: Deadline, stage: "baseline" | "candidate" | "final") {
    for (const task of this.config.checks) {
      const result = await this.runTask({ ...task, artifact, budget });
      if (result.stopped || result.signal) throw new Error(`${task.name}: ${result.stopped ?? result.signal}`);
      if (result.code !== 0) return { kind: "rejected", reason: `required check failed: ${task.name}` };
    }
    if (this.properties) {
      const result = await this.runTask({ name: "frozen-properties", command: this.properties.command, artifact, budget });
      if (result.stopped || result.signal) throw new Error("Generated property runner interrupted");
      if (!passedProperties(this.properties, result)) return { kind: "rejected", reason: "generated property check failed" };
    }
    if (this.config.fuzz) {
      const { command, seed, cases } = this.config.fuzz;
      const args = command.map(arg => arg === "{seed}" ? String(seed) : arg === "{cases}" ? String(cases) : arg) as [string, ...string[]];
      let outcome;
      try {
        const result = await this.runTask({ name: "differential-fuzz", command: args, artifact, budget });
        outcome = judgeFuzz(result, seed, cases);
      } catch (error) {
        outcome = { status: "error" as const, reason: String(error) };
      }
      await appendFile(join(this.output, "fuzz.jsonl"), JSON.stringify({ stage, commit: artifact.commit, seed, cases, ...outcome }) + "\n");
      if (outcome.status === "error") throw new Error(outcome.reason);
      if (outcome.status === "mismatch") return { kind: "rejected", reason: `fuzz mismatch at seed ${seed}, case ${outcome.completed}: ${outcome.detail}` };
    }
    return { kind: "passed" };
  }

  private async sample(artifact: Artifact, budget: Deadline) {
    const result = await this.runTask({ name: "measure", command: this.config.measure, artifact, budget });
    const raw: unknown = JSON.parse(requireSuccess(result, "measure"));
    const sample = measurement.parse(raw);
    for (const name of [...Object.keys(this.config.secondaryMax), ...Object.keys(this.config.exploration?.regressionLimits ?? {})]) {
      if (!Object.hasOwn(sample.secondary, name)) throw new Error(`Required secondary metric missing: ${name}`);
    }
    return sample;
  }

  secondaryFailure(samples: Measurement[]) {
    for (const [name, limit] of Object.entries(this.config.secondaryMax)) {
      if (samples.some(({ secondary }) => (secondary[name] ?? Infinity) > limit)) return `secondary limit exceeded: ${name}`;
    }
  }

  regressionFailure(pair: { before: Measurement[]; after: Measurement[] }) {
    for (const [name, percent] of Object.entries(this.config.exploration?.regressionLimits ?? {})) {
      const before = median(pair.before.map(sample => sample.secondary[name]!));
      const after = median(pair.after.map(sample => sample.secondary[name]!));
      if (after - before > Math.abs(before) * percent / 100) return `secondary regression: ${name} (${before} → ${after})`;
    }
  }

  async paired(reference: Artifact, candidate: Artifact, budget: Deadline) {
    const before: Measurement[] = [];
    const after: Measurement[] = [];
    const changes: number[] = [];
    for (let index = 0; index < this.config.samples; index += 1) {
      const referenceFirst = index % 2 === 0;
      const first = await this.sample(referenceFirst ? reference : candidate, budget);
      const second = await this.sample(referenceFirst ? candidate : reference, budget);
      const baseline = referenceFirst ? first : second;
      const trial = referenceFirst ? second : first;
      before.push(baseline);
      after.push(trial);
      changes.push(change(baseline, trial));
    }
    return {
      reference: reference.commit,
      candidate: candidate.commit,
      before,
      after,
      primary: primaryMedian(after),
      improvementPercent: median(changes),
      noisePercent: Math.max(...changes.map(Math.abs)),
    };
  }

  async diagnose(artifact: Artifact, budget: Deadline) {
    const observations: { name: string; result: string }[] = [];
    for (const task of this.config.diagnostics) {
      try {
        const result = await this.runTask({ ...task, artifact, budget });
        observations.push({ name: task.name, result: requireSuccess(result, task.name).slice(0, 16_000) });
      } catch (error) {
        observations.push({ name: task.name, result: String(error) });
      }
    }
    return observations;
  }
}
