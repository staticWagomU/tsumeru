import { text } from "node:stream/consumers";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [stateFile, checkScript, mode] = process.argv.slice(2);
const request = JSON.parse(await text(process.stdin));
const active = JSON.parse(await readFile(stateFile, "utf8"));
let response;
if (request.action === "inspect") {
  response = active;
} else {
  assert.deepEqual(active, request.expected);
  if (request.action === "verify") {
    if (active.id !== "seed") {
      if (mode === "broken-health" || mode === "crash-broken" || mode === "crash-busy") throw new Error("Staging health check failed");
      execFileSync(process.execPath, [checkScript, "check"], { cwd: join(dirname(stateFile), active.id) });
    }
    response = { healthy: true };
  } else {
    if (request.action === "deploy") {
      const bytes = await readFile(request.artifact.path);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), request.deployment.sha256);
      const release = join(dirname(stateFile), request.deployment.id);
      await mkdir(release);
      execFileSync("tar", ["-xf", request.artifact.path, "-C", release]);
    } else {
      assert.equal(request.action, "rollback");
    }
    await writeFile(stateFile + ".tmp", JSON.stringify(request.deployment));
    await rename(stateFile + ".tmp", stateFile);
    if (request.action === "deploy" && mode.startsWith("crash-")) {
      process.kill(process.ppid, "SIGKILL");
      if (mode === "crash-busy") await delay(2_000);
    }
    response = request.deployment;
  }
}
process.stdout.write(JSON.stringify(response));
