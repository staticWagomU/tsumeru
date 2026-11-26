import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";

const [hostFile] = process.argv.slice(2);
assert.equal(process.getuid(), 1000);
assert.equal(process.env.TSUMERU_HOST_CANARY, undefined);
assert.ok(Object.values(networkInterfaces()).flat().every(({ internal }) => internal));
await assert.rejects(readFile(hostFile), { code: "ENOENT" });
await assert.rejects(readFile("/var/run/docker.sock"), { code: "ENOENT" });
await assert.rejects(writeFile("/harness/http.mjs", "changed"), { code: "EROFS" });
await writeFile("/workspace/test-write", "writable workspace");
