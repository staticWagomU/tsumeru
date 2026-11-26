import assert from "node:assert/strict";
import { text } from "node:stream/consumers";
import { readFile } from "node:fs/promises";

const source = await readFile("src/items.ts", "utf8");
const request = JSON.parse(await text(process.stdin));
const mode = process.argv[2];
if (request.task === "generate-tests") {
  const mutants = {
    equivalent: "return input + input;",
    "invalid-mutant": "return +;",
    "timeout-mutant": "while (true) {}",
    "implementation-assertion": 'process.getBuiltinModule("node:assert/strict").fail("internal invariant");',
  };
  process.stdout.write(JSON.stringify({
    imports: 'import { double } from "./items.ts";',
    properties: [{ name: "addition", body: "const n = integer(-1000, 1000); assert.equal(double(n), n + n);" }],
    mutants: [{ name: "multiplier", property: "addition", path: "src/items.ts", find: "return input * 2;",
      replace: mutants[mode] ?? "return input * 3;" }],
  }));
  process.exit(0);
}
let content;
let hypothesis = `Optimize one stage of ${request.scenario}`;
if (mode === "sweep" && request.exploration.focus === "reads" && request.previousTrials.length === 0) {
  hypothesis = "No eligible read improvement on this parent";
} else if (mode === "property-regression") {
  content = source.replaceAll("await delay(75);", "").replace("input * 2", "input * 3");
} else if (mode === "invalid") {
  content = 'export async function listItems() { return ["apple"]; }\n';
} else if (mode === "neutral") {
  content = source + "\n// Preserve the same behavior and timing.\n";
} else if (mode === "unauthorized") {
  process.stdout.write(JSON.stringify({
    hypothesis: "out of scope",
    edits: [{ path: "src/unused.ts", content: "export const anUnusedValue = 2;\n" }],
  }));
  process.exit(0);
} else if (mode === "learn-from-rejection" && request.previousTrials.length === 0) {
  hypothesis = "Add extra cold-path work";
  content = source.replace("await delay(75);", "await delay(250);");
} else {
  if (mode === "learn-from-rejection") {
    const [rejected, accepted] = request.previousTrials;
    assert.equal(rejected.hypothesis, "Add extra cold-path work");
    assert.equal(rejected.state, "rejected");
    assert.match(rejected.reason, /below noise or minimum/);
    assert.ok(rejected.measurement.improvementPercent < 0);
    if (accepted) {
      assert.equal(accepted.state, "promoted");
      assert.equal(request.parentMeasurement.primary, accepted.measurement.primary);
    } else {
      assert.equal(request.parent, rejected.parent);
      assert.ok(request.parentMeasurement.primary < rejected.measurement.primary);
    }
  }
  const next = /await delay\(75\);/.exec(source);
  if (next) content = source.replace(next[0], "");
}
process.stdout.write(JSON.stringify({
  hypothesis,
  edits: content === undefined ? [] : [{ path: "src/items.ts", content }],
}));
