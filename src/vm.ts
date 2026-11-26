import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Settings } from "./config.js";
import { writeJson } from "./json.js";
import { execute, processEnv, requireSuccess } from "./process.js";
import type { RuntimeRunner } from "./runner.js";

type Phase = "exploration" | "final";
type Lease = {
  phase: Phase;
  profile: string;
  bootMs?: number;
  imageLoadMs?: number;
  disposeMs?: number;
  state: "starting" | "ready" | "disposed" | "cleanup-failed";
  reason?: string;
};

export class EvaluationVMs {
  private leases: Lease[] = [];

  constructor(private settings: Settings["runner"], private temp: string, private output: string) {}

  private save() {
    return writeJson(join(this.output, "vm.json"), this.leases);
  }

  private env() {
    return { ...processEnv, HOME: homedir(), COLIMA_HOME: process.env.COLIMA_HOME };
  }

  private async colima(profile: string, timeoutMs: number, ...args: string[]) {
    const result = await execute({ command: ["colima", "--profile", profile, ...args], cwd: this.temp, env: this.env(), timeoutMs });
    if (result.code !== 0 || result.stopped) throw new Error(`Colima ${args[0]}: ${result.stopped ?? result.stderr.trim().slice(-2_000)}`);
    return result.elapsedMs;
  }

  async start(phase: Phase): Promise<RuntimeRunner> {
    const config = this.settings;
    if (config.kind !== "colima") return config;
    if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error("The Colima VM runner requires Apple silicon macOS");
    if (!(await stat(config.imageArchive)).isFile()) throw new Error("Docker image archive must be a file");
    const base = resolve(process.env.COLIMA_HOME ?? join(homedir(), ".colima"));
    const profile = "ts-" + randomBytes(7).toString("hex");
    try {
      await lstat(join(base, profile));
      throw new Error("Generated Colima profile already exists");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    // Colima's VM preparation runs on the host. Candidate code runs only in an
    // offline container inside the VM and never receives the Docker socket.
    const socket = join(base, profile, "docker.sock");
    const lease: Lease = { phase, profile, state: "starting" };
    this.leases.push(lease);
    await this.save();
    try {
      const start = performance.now();
      lease.bootMs = await this.colima(profile, config.startupTimeoutMs, "start",
        "--vm-type", "vz", "--runtime", "docker", "--cpus", "2", "--memory", "3", "--disk", "12",
        "--template=false", "--activate=false", "--mount", "none", "--binfmt=false",
        "--ssh-agent=false", "--ssh-config=false");
      const docker = ["docker", "--config", this.temp, "--host", `unix://${socket}`] as const;
      const remaining = () => Math.floor(config.startupTimeoutMs - (performance.now() - start));
      const loadTimeout = remaining();
      if (loadTimeout <= 0) throw new Error("VM preparation timed out before image load");
      const result = await execute({
        command: [...docker, "load"], cwd: this.temp, timeoutMs: loadTimeout,
        input: createReadStream(config.imageArchive),
      });
      if (result.code !== 0 || result.stopped) throw new Error(`VM image load: ${result.stopped ?? result.stderr.trim().slice(-2_000)}`);
      lease.imageLoadMs = result.elapsedMs;
      const image = await execute({
        command: [...docker, "image", "inspect", "--format", "{{.Id}}", config.image],
        cwd: this.temp, timeoutMs: remaining(),
      });
      if (requireSuccess(image, "VM image verification").trim() !== config.image) throw new Error("Loaded VM image ID mismatch");
      lease.state = "ready";
      await this.save();
      return { kind: "docker", image: config.image, socket };
    } catch (error) {
      lease.reason = String(error);
      await this.dispose(lease);
      throw error;
    }
  }

  private async dispose(lease: Lease) {
    try {
      lease.disposeMs = await this.colima(lease.profile, 90_000, "delete", "--force", "--data");
      lease.state = "disposed";
    } catch (error) {
      lease.state = "cleanup-failed";
      lease.reason = [lease.reason, String(error)].filter(Boolean).join("; ");
    }
    await this.save();
  }

  async close(phase: Phase) {
    for (const lease of this.leases) {
      if (lease.phase === phase && (lease.state === "ready" || lease.state === "starting")) await this.dispose(lease);
    }
  }

  async withFinal<T>(use: (runner: RuntimeRunner) => Promise<T>) {
    const runner = await this.start("final");
    try {
      return await use(runner);
    } finally {
      await this.close("final");
    }
  }
}
