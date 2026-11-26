import { text } from "node:stream/consumers";
import { readFile } from "node:fs/promises";

const source = await readFile("src/items.ts", "utf8");
const request = JSON.parse(await text(process.stdin));
const mode = process.argv[2];
let content;
if (mode === "invalid") {
  content = 'export async function listItems() { return ["apple"]; }\n';
} else if (mode === "neutral") {
  content = source + "\n// Preserve the same behavior and timing.\n";
} else if (mode === "unauthorized") {
  process.stdout.write(JSON.stringify({
    hypothesis: "out of scope",
    edits: [{ path: "src/unused.ts", content: "export const anUnusedValue = 2;\n" }],
  }));
  process.exit(0);
} else {
  const next = /await delay\(75\);/.exec(source);
  if (next) content = source.replace(next[0], "");
}
process.stdout.write(JSON.stringify({
  hypothesis: `Optimize one stage of ${request.scenario}`,
  edits: content === undefined ? [] : [{ path: "src/items.ts", content }],
}));
