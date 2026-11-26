import { join } from "node:path";
import { z } from "zod";
import { deployment } from "./config.js";
import type { Deployment, Settings } from "./config.js";
import { writeJson } from "./json.js";
import { execute, processEnv, requireSuccess } from "./process.js";
import { digest } from "./repository.js";
import type { Artifact } from "./repository.js";

const health = z.object({ healthy: z.literal(true) });

export async function publish({ config, artifact, runId, output, cwd }: {
  config: NonNullable<Settings["release"]>;
  artifact: Artifact;
  runId: string;
  output: string;
  cwd: string;
}) {
  const current = { id: runId, sha256: artifact.sha256 };
  const env = { ...processEnv };
  for (const key of config.env) env[key] = process.env[key];
  const write = (state: string, previous?: Deployment, reason?: string) =>
    writeJson(join(output, "release.json"), { state, current, previous, reason });
  const call = async (input: object): Promise<unknown> => JSON.parse(requireSuccess(
    await execute({ command: config.command, cwd, timeoutMs: config.timeoutMs, env, input: JSON.stringify(input) }),
    "release adapter",
  ));
  const inspect = async () => deployment.parse(await call({ action: "inspect" }));
  const verify = async (expected: Deployment) => health.parse(await call({ action: "verify", expected }));
  const same = (left: Deployment, right: Deployment) => left.id === right.id && left.sha256 === right.sha256;

  await write("preflight");
  let previous: Deployment;
  try {
    if (await digest(artifact.path) !== current.sha256) throw new Error("Verified artifact checksum changed");
    previous = await inspect();
    await verify(previous);
  } catch (error) {
    await write("release-failed", undefined, String(error));
    return "release-failed";
  }

  await write("deploying", previous);
  try {
    const deployed = deployment.parse(await call({ action: "deploy", expected: previous, deployment: current, artifact }));
    if (!same(deployed, current)) throw new Error("Deployment identity mismatch");
    await verify(current);
    if (!same(await inspect(), current)) throw new Error("Deployment changed during verification");
    await write("published", previous);
    return "published";
  } catch (error) {
    const reason = String(error);
    try {
      const active = await inspect();
      if (same(active, previous)) {
        await verify(previous);
        await write("release-failed", previous, reason);
        return "release-failed";
      }
      if (!same(active, current)) throw new Error("Active deployment belongs to another run");
      await write("rolling-back", previous, reason);
      const restored = deployment.parse(await call({ action: "rollback", expected: current, deployment: previous }));
      if (!same(restored, previous)) throw new Error("Rollback identity mismatch");
      await verify(previous);
      if (!same(await inspect(), previous)) throw new Error("Deployment changed during rollback verification");
      await write("rolled-back", previous, reason);
      return "rolled-back";
    } catch (recoveryError) {
      await write("rollback-unconfirmed", previous, `${reason}; ${String(recoveryError)}`);
      return "rollback-unconfirmed";
    }
  }
}
