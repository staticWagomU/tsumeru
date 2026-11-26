import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { z } from "zod";
import { deployment } from "./config.js";
import type { Deployment, Settings } from "./config.js";
import { writeJson } from "./json.js";
import { execute, processEnv, requireSuccess } from "./process.js";
import { digest } from "./repository.js";
import type { Artifact } from "./repository.js";

const health = z.object({ healthy: z.literal(true) });
const journalSchema = z.object({
  state: z.enum([
    "preflight", "deploying", "rolling-back", "recovery-pending", "rollback-unconfirmed",
    "published", "release-failed", "rolled-back", "recovery-conflict",
  ]),
  current: deployment,
  previous: deployment.optional(),
  configId: z.string(),
  ownerPid: z.number().int().positive(),
  adapterPid: z.number().int().positive().optional(),
  reason: z.string().optional(),
});
type Journal = z.infer<typeof journalSchema>;
type ReleaseConfig = NonNullable<Settings["release"]>;
const pending = new Set<Journal["state"]>(["preflight", "deploying", "rolling-back", "recovery-pending", "rollback-unconfirmed"]);
const same = (left: Deployment, right: Deployment) => left.id === right.id && left.sha256 === right.sha256;

function configId(config: ReleaseConfig, file: string) {
  return createHash("sha256").update(JSON.stringify({ file, config })).digest("hex");
}

function adapter(config: ReleaseConfig, cwd: string) {
  const env = { ...processEnv };
  for (const key of config.env) env[key] = process.env[key];
  const call = async (input: object, beforeInput?: (pid: number) => Promise<void>): Promise<unknown> => JSON.parse(requireSuccess(
    await execute({ command: config.command, cwd, timeoutMs: config.timeoutMs, env, input: JSON.stringify(input), beforeInput }),
    "release adapter",
  ));
  const inspect = async () => deployment.parse(await call({ action: "inspect" }));
  return {
    inspect,
    async verify(expected: Deployment) {
      health.parse(await call({ action: "verify", expected }));
      if (!same(await inspect(), expected)) throw new Error("Active deployment changed during verification");
    },
    async deploy(expected: Deployment, target: Deployment, artifact: Artifact, beforeInput: (pid: number) => Promise<void>) {
      const deployed = deployment.parse(await call({ action: "deploy", expected, deployment: target, artifact }, beforeInput));
      if (!same(deployed, target)) throw new Error("Deployment identity mismatch");
    },
    async rollback(expected: Deployment, target: Deployment, beforeInput: (pid: number) => Promise<void>) {
      const restored = deployment.parse(await call({ action: "rollback", expected, deployment: target }, beforeInput));
      if (!same(restored, target)) throw new Error("Rollback identity mismatch");
    },
  };
}

async function record(path: string, journal: Journal) {
  await writeJson(path, { ...journal, ownerPid: process.pid });
  return journal.state;
}

function recordAdapter(path: string, journal: Journal) {
  return async (adapterPid: number) => {
    await record(path, { ...journal, adapterPid });
  };
}

async function reconcile(path: string, client: ReturnType<typeof adapter>, journal: Journal, rollback: boolean) {
  const { current, previous } = journal;
  if (!previous) {
    if (journal.state !== "preflight") throw new Error("Release journal is missing the previous deployment");
    return record(path, { ...journal, state: "release-failed", reason: "Stopped before deployment" });
  }
  let reason = journal.reason;
  try {
    const active = await client.inspect();
    if (same(active, previous)) {
      await client.verify(previous);
      const restored = journal.state === "rolling-back" || journal.state === "rollback-unconfirmed";
      return record(path, { ...journal, state: restored ? "rolled-back" : "release-failed", reason });
    }
    if (!same(active, current)) {
      return record(path, { ...journal, state: "recovery-conflict", reason: "Active deployment does not match this run or its previous deployment" });
    }
    if (!rollback) {
      try {
        await client.verify(current);
        return record(path, { ...journal, state: "published", reason: undefined });
      } catch (error) {
        rollback = true;
        reason = String(error);
      }
    }

    const rollingBack: Journal = { ...journal, state: "rolling-back", reason };
    await record(path, rollingBack);
    await client.rollback(current, previous, recordAdapter(path, rollingBack));
    await client.verify(previous);
    return record(path, { ...journal, state: "rolled-back", reason });
  } catch (error) {
    return record(path, {
      ...journal,
      state: rollback ? "rollback-unconfirmed" : "recovery-pending",
      reason: [reason, String(error)].filter(Boolean).join("; "),
    });
  }
}

export async function publish({ config, artifact, runId, output, configFile }: {
  config: ReleaseConfig;
  artifact: Artifact;
  runId: string;
  output: string;
  configFile: string;
}) {
  const path = join(output, "release.json");
  const current = { id: runId, sha256: artifact.sha256 };
  const journal: Journal = { state: "preflight", current, configId: configId(config, configFile), ownerPid: process.pid };
  const client = adapter(config, dirname(configFile));
  await record(path, journal);
  let previous: Deployment;
  try {
    if (await digest(artifact.path) !== current.sha256) throw new Error("Verified artifact checksum changed");
    previous = await client.inspect();
    if (previous.id === runId) throw new Error("Run ID is already active");
    await client.verify(previous);
  } catch (error) {
    return record(path, { ...journal, state: "release-failed", reason: String(error) });
  }

  const deploying: Journal = { ...journal, previous, state: "deploying" };
  await record(path, deploying);
  try {
    await client.deploy(previous, current, artifact, recordAdapter(path, deploying));
    await client.verify(current);
  } catch (error) {
    return reconcile(path, client, { ...deploying, reason: String(error) }, true);
  }
  return record(path, { ...deploying, state: "published" });
}

function processIsAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
}

export async function recoverRelease(output: string, config: ReleaseConfig, configFile: string) {
  const path = join(output, "release.json");
  const journal = journalSchema.parse(JSON.parse(await readFile(path, "utf8")));
  if (journal.configId !== configId(config, configFile)) throw new Error("Use the same release configuration and path as the original run");
  const runPath = join(output, "run.json");
  const run = z.looseObject({ runId: z.string(), best: z.object({ sha256: z.string() }) })
    .parse(JSON.parse(await readFile(runPath, "utf8")));
  if (!same(journal.current, { id: run.runId, sha256: run.best.sha256 })) {
    throw new Error("Release journal does not match the verified run");
  }
  let state = journal.state;
  if (pending.has(state)) {
    if (processIsAlive(journal.ownerPid) || (journal.adapterPid && processIsAlive(journal.adapterPid))) {
      throw new Error("The previous release, recovery, or release adapter process is still running");
    }
    const rollback = state === "rolling-back" || state === "rollback-unconfirmed";
    const claimed = { ...journal, adapterPid: undefined };
    await record(path, claimed);
    state = await reconcile(path, adapter(config, dirname(configFile)), claimed, rollback);
  }
  const result = journalSchema.parse(JSON.parse(await readFile(path, "utf8")));
  await writeJson(runPath, { ...run, state, reason: result.reason });
  return { state, reason: result.reason, output };
}
