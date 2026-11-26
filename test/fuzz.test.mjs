import test from "node:test";
import assert from "node:assert/strict";
import { judgeFuzz } from "../dist/fuzz.js";

const result = (code, body) => ({ code, stdout: Buffer.from(JSON.stringify(body)), stopped: null, signal: null });
test("accepts a complete matching corpus and identifies the first divergent input", () => {
  assert.equal(judgeFuzz(result(0, { seed: 8, completed: 16 }), 8, 16).status, "passed");
  const mismatch = judgeFuzz(result(1, { seed: 8, completed: 2, detail: "palette" }), 8, 16);
  assert.deepEqual(mismatch, { status: "mismatch", completed: 2, detail: "palette" });
});
test("partial passes, seed drift, runner failure and timeouts cannot qualify a candidate", () => {
  for (const observation of [
    result(0, { seed: 8, completed: 0 }), result(0, { seed: 9, completed: 16 }),
    result(2, { seed: 8, completed: 2, detail: "cannot read fixture" }),
    { ...result(0, { seed: 8, completed: 16 }), stopped: "timeout" },
  ]) assert.throws(() => judgeFuzz(observation, 8, 16));
});
test("preserves observed values on mismatch and rejects contradictory passes", () => {
  const difference = { field: "image.data[3]", expected: 0, actual: 255 };
  assert.deepEqual(judgeFuzz(result(1, { seed: 8, completed: 0, detail: "alpha", difference }), 8, 16).difference, difference);
  assert.throws(() => judgeFuzz(result(0, { seed: 8, completed: 16, difference }), 8, 16));
});
