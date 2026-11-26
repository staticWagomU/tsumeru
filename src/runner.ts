import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import type { Settings } from "./config.js";
import { execute } from "./process.js";
import type { CommandResult } from "./process.js";
import { withSnapshot } from "./repository.js";
import type { Artifact } from "./repository.js";

export type RuntimeRunner = Exclude<Settings["runner"], { kind: "colima" }>;

export async function runEvaluation({ runner, temp, artifact, command, timeoutMs }: {
  runner: RuntimeRunner;
  temp: string;
  artifact: Artifact;
  command: [string, ...string[]];
  timeoutMs: number;
}): Promise<CommandResult> {
  if (timeoutMs <= 0) throw new Error("Phase budget exhausted");
  if (runner.kind === "local") {
    return withSnapshot(temp, artifact, (cwd) => execute({ command, cwd, timeoutMs }));
  }

  const name = `tsumeru-evaluation-${randomUUID()}`;
  const docker = ["docker", "--config", temp, "--host", `unix://${runner.socket}`] as const;
  const containerTimeout = Math.ceil(timeoutMs / 1000);
  const result = await execute({
    command: [
      ...docker, "run", "--name", name, "--rm", "--init", "--interactive", "--pull", "never",
      "--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
      "--user", "1000:1000", "--pids-limit", "128", "--cpus", "2",
      "--memory", "1g", "--memory-swap", "1g",
      "--shm-size", "128m",
      "--tmpfs", "/workspace:rw,exec,nosuid,nodev,size=512m,uid=1000,gid=1000,mode=0700",
      "--tmpfs", "/tmp:rw,exec,nosuid,nodev,size=256m,mode=1777",
      "--workdir", "/workspace", "--env", "HOME=/tmp", "--entrypoint", "/bin/sh",
      runner.image, "-c", 'tar -xf - && exec timeout -k 1s -- "$@" </dev/null',
      "tsumeru-runner", `${containerTimeout}s`, ...command,
    ],
    cwd: temp,
    timeoutMs,
    input: createReadStream(artifact.path),
  });
  if (result.stopped) {
    const cleanup = await execute({ command: [...docker, "rm", "-f", name], cwd: temp, timeoutMs: 5_000 });
    if (cleanup.code !== 0 && !cleanup.stderr.includes("No such container")) {
      return { ...result, stopped: `${result.stopped}; could not confirm removal of ${name}` };
    }
  }
  if (result.code === 125) return { ...result, stopped: result.stopped ?? "Docker could not start the evaluation container" };
  return result;
}
