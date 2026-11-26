import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const { listItems } = await import(pathToFileURL(resolve("src/items.ts")).href);
const server = createServer(async (_request, response) => {
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(await listItems()));
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
const url = `http://127.0.0.1:${address.port}/items`;

try {
  const start = performance.now();
  const response = await fetch(url);
  const items = await response.json();
  const elapsed = performance.now() - start;
  if (process.argv[2] === "check") {
    assert.equal(response.status, 200);
    assert.deepEqual(items, ["apple", "banana"]);
  } else {
    process.stdout.write(JSON.stringify({ primary: elapsed, secondary: { errors: Number(!response.ok) } }));
  }
} finally {
  server.closeAllConnections();
  await new Promise((resolveClose) => server.close(resolveClose));
}
