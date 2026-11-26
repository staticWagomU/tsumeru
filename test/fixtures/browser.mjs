import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { chromium } from "playwright";

const setupStart = performance.now();
const source = stripTypeScriptTypes(await readFile("src/items.ts", "utf8"));
const html = `<!doctype html><meta charset="utf-8">
<button id="load">Load items</button><ul id="items"></ul>
<script type="module">
import { listItems } from "/items.js";
document.querySelector("#load").addEventListener("click", async () => {
  performance.mark("items-requested");
  const values = await listItems();
  for (const value of values) {
    const item = document.createElement("li");
    item.textContent = value;
    document.querySelector("#items").append(item);
  }
  requestAnimationFrame(() => requestAnimationFrame(() => {
    performance.measure("items-rendered", "items-requested");
  }));
});
</script>`;
const server = createServer((request, response) => {
  const script = request.url === "/items.js";
  response.setHeader("content-type", script ? "text/javascript" : "text/html; charset=utf-8");
  response.end(script ? source : html);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
let browser;
try {
  browser = await chromium.launch({ timeout: 8_000 });
  const setupMs = performance.now() - setupStart;
  const measure = process.argv[2] === "measure";
  const samples = [];
  for (let index = 0; index < (measure ? 3 : 1); index += 1) {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(4_000);
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      await page.getByRole("button", { name: "Load items" }).click();
      await page.waitForFunction(() => performance.getEntriesByName("items-rendered").length === 1);
      assert.deepEqual(await page.getByRole("listitem").allTextContents(), ["apple", "banana"]);
      samples.push(await page.evaluate(() => performance.getEntriesByName("items-rendered")[0].duration));
    } finally {
      await context.close();
    }
  }
  if (measure) {
    samples.sort((a, b) => a - b);
    process.stdout.write(JSON.stringify({
      primary: samples[1], secondary: {}, timingsMs: { browserAndServerSetup: setupMs }, samples,
    }));
  }
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
