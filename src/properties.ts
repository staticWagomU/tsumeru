import { createHash } from "node:crypto";
import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { askModel } from "./author.js";
import type { Settings } from "./config.js";
import type { Deadline, Evaluation } from "./evaluate.js";
import { writeJson } from "./json.js";
import { execute, requireSuccess, type CommandResult } from "./process.js";
import { editCandidate, git, gitOutput, snapshot, withSnapshot, type Artifact } from "./repository.js";

const identifier = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const planSchema = z.object({
  imports: z.string().max(4000),
  properties: z.array(z.object({ name: identifier, body: z.string().min(1).max(10000) })).min(1).max(8),
  mutants: z.array(z.object({
    name: identifier, property: identifier, path: z.string(), find: z.string().min(1).max(2000), replace: z.string().max(2000),
  })).min(1).max(12),
});

export type FrozenProperties = { command: [string, ...string[]]; names: string[] };
const marker = (name: string, status: "pass" | "fail") => `TSUMERU_PROPERTY_${status} ${name}`;
function emitted(result: CommandResult, token: string) {
  return result.stdout.toString().split(/\r?\n/).some(line => line.trim().replace(/^# /, "") === token);
}
export function passedProperties(properties: FrozenProperties, result: CommandResult) {
  return !result.stopped && !result.signal && result.code === 0 &&
    properties.names.every(name => emitted(result, marker(name, "pass")));
}

function testSource(plan: z.infer<typeof planSchema>, options: NonNullable<Settings["testGeneration"]>) {
  const header = `import strict from "node:assert/strict";
import { test } from "${options.framework === "node" ? "node:test" : "vitest"}";
${plan.imports}

type Compare = (actual: unknown, expected: unknown) => void;
type Assertions = { equal: Compare; strictEqual: Compare; deepEqual: Compare; deepStrictEqual: Compare; ok: (value: unknown) => void };

function property(name: string, verify: (integer: (min: number, max: number) => number, assert: Assertions) => void) {
  test(name, () => {
    let state = ${options.seed};
    for (let index = 0; index < ${options.cases}; index++) {
      let sampled = false;
      let asserted = false;
      function integer(min: number, max: number) {
        sampled = true;
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return min + Math.floor((state / 0x100000000) * (max - min + 1));
      }
      function compare(check: Compare): Compare {
        return (actual, expected) => {
          asserted = true;
          try {
            check(actual, expected);
          } catch (error) {
            if (error instanceof strict.AssertionError) {
              console.log("TSUMERU_PROPERTY_fail " + name);
              error.message += " (seed ${options.seed}, case " + index + ")";
            }
            throw error;
          }
        };
      }
      const equal = compare(strict.strictEqual);
      const deepEqual = compare(strict.deepStrictEqual);
      verify(integer, { equal, strictEqual: equal, deepEqual, deepStrictEqual: deepEqual, ok: value => equal(Boolean(value), true) });
      if (!sampled || !asserted) throw new Error("Property must generate and check each input");
    }
    console.log("TSUMERU_PROPERTY_pass " + name);
  });
}`;
  const tests = plan.properties.map(p => [
    `property(${JSON.stringify(p.name)}, (integer, assert) => {`,
    ...p.body.split("\n").map(line => "  " + line),
    "});",
  ].join("\n"));
  return [header, ...tests].join("\n\n") + "\n";
}

export async function generateTests(config: Settings, temp: string, work: string, output: string, base: Artifact, evaluator: Evaluation, budget: Deadline) {
  const options = config.testGeneration!;
  const mutants: { name: string; verdict: string; property: string }[] = [];
  const evidence = { base: base.commit, contract: options.contract, seed: options.seed, cases: options.cases, mutants };
  const record = (details: object) => writeJson(join(output, "test-generation.json"), { ...evidence, ...details });
  let path: string | undefined;
  try {
    const prompt = JSON.stringify({
      task: "generate-tests", contract: options.contract, directory: options.directory, allowedFiles: config.allowedFiles,
      instruction: "Read the baseline's existing specification and tests. Generate independent synchronous property-based tests for the supplied contract. imports contains only static imports of application functions relative to the given test directory. Each body must generate varying inputs with integer(min,max) and check expected results with assert.equal, assert.deepEqual, assert.strictEqual, assert.deepStrictEqual or assert.ok (no message argument). Use TypeScript. Do not use the implementation as the oracle, read files, run commands, print markers or catch assertions. Return at least one distinct type-correct, behavior-breaking single-site mutant for each property, linked by its name. Use a unique exact literal source substring in an allowed file. If the contract lacks evidence return empty arrays; the run will stop.",
    });
    const plan = await withSnapshot(temp, base, cwd => askModel(planSchema, {
      config, cwd, temp, prompt, timeoutMs: Math.min(config.commandTimeoutMs, budget.remaining()),
    }));
    await writeJson(join(output, "test-plan.json"), plan);
    const names = plan.properties.map(p => p.name);
    const mutations = plan.mutants.map(m => JSON.stringify([m.path, m.find, m.replace]));
    if (new Set(mutations).size !== mutations.length || new Set(names).size !== names.length || new Set(plan.mutants.map(m => m.name)).size !== plan.mutants.length ||
        names.some(name => !plan.mutants.some(m => m.property === name)) ||
        plan.mutants.some(m => !names.includes(m.property) || !config.allowedFiles.includes(m.path) || m.find === m.replace)) {
      throw new Error("Invalid property names, mutation targets or property coverage");
    }
    let source = testSource(plan, options);
    if (options.format) {
      source = requireSuccess(await execute({
        cwd: temp, command: options.format, input: source,
        timeoutMs: Math.min(config.commandTimeoutMs, budget.remaining()),
      }), "property formatter");
    }
    const hash = createHash("sha256").update(source).digest("hex");
    path = `${options.directory}/tsumeru-${hash.slice(0, 16)}.test.ts`;
    await git(work, "checkout", "--detach", "--force", base.commit);
    if (await realpath(join(work, options.directory)) !== join(work, options.directory)) throw new Error("Expected a regular test directory");
    const existing = await git(work, "ls-files", "--", path);
    if (existing) {
      if (await gitOutput(work, "show", base.commit + ":" + path) !== source || await realpath(join(work, path)) !== join(work, path)) throw new Error("Generated test path collision");
    } else {
      await writeFile(join(work, path), source, { flag: "wx" });
      await git(work, "add", "--", path);
      await git(work, "commit", "-m", "test: add generated behavioral properties");
    }
    const artifact = await snapshot(work, await git(work, "rev-parse", "HEAD"), join(output, "tested-base.tar"));
    const command = options.command.map(arg => arg === "{test}" ? path! : arg) as [string, ...string[]];
    const properties = { command, names };
    const baseline = await evaluator.runTask({ name: "property-baseline", command, artifact, budget });
    if (!passedProperties(properties, baseline)) throw new Error("Generated properties did not all pass on the baseline");
    for (const mutant of plan.mutants) {
      const original = await gitOutput(work, "show", artifact.commit + ":" + mutant.path);
      let verdict = "invalid";
      if (original.split(mutant.find).length === 2) {
        const content = original.replace(mutant.find, () => mutant.replace);
        const edit = await editCandidate(work, artifact.commit, [{ path: mutant.path, content }], config, mutant.name);
        if (edit.commit) {
          const changed = await snapshot(work, edit.commit, join(temp, "mutant.tar"));
          const result = await evaluator.runTask({ name: "mutant-" + mutant.name, command, artifact: changed, budget });
          if (result.stopped === "timeout" || (config.runner.kind !== "local" && result.code === 124)) verdict = "timeout";
          else if (result.stopped || result.signal) verdict = "runner-error";
          else if (passedProperties(properties, result)) verdict = "survived";
          else if (result.code !== null && result.code !== 0 && emitted(result, marker(mutant.property, "fail"))) verdict = "killed";
        }
      }
      mutants.push({ name: mutant.name, property: mutant.property, verdict });
      await record({ state: "qualifying", path, names });
    }
    if (mutants.some(m => m.verdict !== "killed")) throw new Error("Mutation qualification failed; inspect individual verdicts");
    await git(work, "diff", "--binary", "--output", join(output, "tests.patch"), base.commit, artifact.commit);
    await record({ state: "qualified", path, names, hash, commit: artifact.commit });
    return { artifact, properties };
  } catch (error) {
    await record({ state: "insufficient-verification", path, reason: String(error) });
    throw error;
  }
}
