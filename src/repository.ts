import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { execute, processEnv, requireSuccess } from "./process.js";
import type { Settings } from "./config.js";

const gitEnv = {
  ...processEnv,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "tsumeru",
  GIT_AUTHOR_EMAIL: "tsumeru@localhost",
  GIT_COMMITTER_NAME: "tsumeru",
  GIT_COMMITTER_EMAIL: "tsumeru@localhost",
};

export async function gitOutput(cwd: string, ...args: string[]) {
  return requireSuccess(await execute({ command: ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], cwd, env: gitEnv, timeoutMs: 30_000 }), "git");
}

export async function git(cwd: string, ...args: string[]) {
  return (await gitOutput(cwd, ...args)).trim();
}

export type Artifact = { commit: string; path: string; sha256: string };

export async function snapshot(repo: string, commit: string, path: string): Promise<Artifact> {
  requireSuccess(await execute({ command: ["git", "archive", "--format=tar", "-o", path, commit], cwd: repo, env: gitEnv, timeoutMs: 30_000 }), "git archive");
  return { commit, path, sha256: await digest(path) };
}

export async function digest(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function withSnapshot<T>(temp: string, artifact: Artifact, use: (cwd: string) => Promise<T>) {
  const cwd = await mkdtemp(join(temp, "checkout-"));
  try {
    requireSuccess(await execute({ command: ["tar", "-xf", artifact.path], cwd, timeoutMs: 30_000 }), "extract snapshot");
    return await use(cwd);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export function isWithin(root: string, path: string) {
  const child = relative(root, path);
  return child === "" || (child !== ".." && !child.startsWith(`..${sep}`) && resolve(root, child) === path);
}

export async function editCandidate(repo: string, parent: string, edits: { path: string; content: string }[], config: Settings, message: string) {
  const paths = edits.map(({ path }) => path);
  if (new Set(paths).size !== paths.length || paths.some((path) => !config.allowedFiles.includes(path))) {
    return { kind: "rejected", reason: "duplicate or unauthorized source path" };
  }
  await git(repo, "checkout", "--detach", "--force", parent);
  for (const { path } of edits) {
    const full = join(repo, path);
    const stat = await lstat(full).catch(() => null);
    if (!stat?.isFile() || await realpath(full) !== full) return { kind: "rejected", reason: `not a regular tracked file: ${path}` };
  }
  for (const { path, content } of edits) await writeFile(join(repo, path), content);
  await git(repo, "add", "--", ...paths);
  if (!await git(repo, "diff", "--cached", "--name-only")) return { kind: "rejected", reason: "empty change" };
  await git(repo, "commit", "-m", message);
  return { kind: "candidate", commit: await git(repo, "rev-parse", "HEAD") };
}
