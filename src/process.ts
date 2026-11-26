import { spawn } from "node:child_process";
import { constants } from "node:os";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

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

export async function execute({ command: [file, ...args], cwd, timeoutMs, env = processEnv, input, beforeInput, limit = 2_000_000 }: {
  command: readonly [string, ...string[]];
  cwd: string;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
  input?: string | Readable;
  beforeInput?: (pid: number) => Promise<void>;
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
    let preparation: Promise<void> | undefined;
    function kill() {
      if (!child.pid) return;
      try {
        process.kill(grouped ? -child.pid : child.pid, constants.signals.SIGKILL);
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ESRCH") return;
        // Group cleanup can race with the final exit notification on macOS.
        // Preserve a timeout or interruption so its run still records a verdict.
        stopped ??= `could not confirm process cleanup: ${String(error)}`;
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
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
    function sendInput() {
      if (input instanceof Readable) {
        void pipeline(input, child.stdin).catch((error: unknown) => {
          if (error instanceof Error && "code" in error && ["EPIPE", "ERR_STREAM_PREMATURE_CLOSE"].includes(String(error.code))) return;
          stop("failed to stream command input");
        });
      } else {
        child.stdin.end(input);
      }
    }
    if (beforeInput) {
      child.once("spawn", () => {
        if (!child.pid) return stop("could not identify command process");
        preparation = beforeInput(child.pid).then(() => {
          if (!stopped) sendInput();
        }).catch(() => stop("could not prepare command input"));
      });
    } else sendInput();
    child.once("exit", kill);
    child.once("error", (error) => {
      clearTimeout(timer);
      active.delete(cancel);
      reject(error);
    });
    child.once("close", async (code, signal) => {
      clearTimeout(timer);
      active.delete(cancel);
      await preparation;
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
