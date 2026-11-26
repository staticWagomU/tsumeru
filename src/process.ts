import { spawn } from "node:child_process";
import { constants } from "node:os";

export const processEnv: NodeJS.ProcessEnv = Object.fromEntries(
  ["PATH", "LANG", "LC_ALL", "TMPDIR", "SystemRoot"]
    .flatMap((key) => process.env[key] ? [[key, process.env[key]]] : []),
);

export type CommandResult = {
  code: number | null;
  signal: string | null;
  stdout: Buffer;
  stderr: string;
  elapsedMs: number;
  stopped: string | null;
};

const active = new Set<() => void>();
export function cancelCommands() {
  for (const cancel of active) cancel();
}

export async function execute({ command: [file, ...args], cwd, timeoutMs, env = processEnv, input, limit = 2_000_000 }: {
  command: readonly [string, ...string[]];
  cwd: string;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
  input?: string;
  limit?: number;
}): Promise<CommandResult> {
  if (timeoutMs <= 0) throw new Error("Phase budget exhausted");
  const start = performance.now();
  return new Promise((resolve, reject) => {
    const grouped = process.platform !== "win32";
    const child = spawn(file, args, { cwd, env, detached: grouped, stdio: ["pipe", "pipe", "pipe"] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let size = 0;
    let stopped: string | null = null;
    function kill() {
      if (!child.pid) return;
      try {
        process.kill(grouped ? -child.pid : child.pid, constants.signals.SIGKILL);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
      }
    }
    function stop(reason: string) {
      stopped ??= reason;
      kill();
    }
    const cancel = () => stop("interrupted");
    active.add(cancel);
    const timer = setTimeout(() => stop("timeout"), timeoutMs);
    function collect(data: Buffer, output: Buffer[]) {
      size += data.length;
      if (size > limit) stop("output limit exceeded");
      else output.push(data);
    }
    child.stdout.on("data", (data: Buffer) => collect(data, stdout));
    child.stderr.on("data", (data: Buffer) => collect(data, stderr));
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
    child.once("exit", kill);
    child.once("error", (error) => {
      clearTimeout(timer);
      active.delete(cancel);
      reject(error);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      active.delete(cancel);
      resolve({ code, signal, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString("utf8"), elapsedMs: performance.now() - start, stopped });
    });
  });
}

export function requireSuccess(result: CommandResult, label: string) {
  if (result.code !== 0 || result.stopped) {
    throw new Error(`${label}: ${result.stopped ?? result.signal ?? `exit ${result.code}`}`);
  }
  return result.stdout.toString("utf8");
}
