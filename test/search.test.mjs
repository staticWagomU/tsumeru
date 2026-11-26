import assert from "node:assert/strict";
import test from "node:test";
import { SearchQueue } from "../dist/search.js";
import { Evaluation } from "../dist/evaluate.js";

test("a promotion reopens plateaued and blocked areas; errors never count as exhaustion", () => {
  const queue = new SearchQueue(["draw", "load"], 2);
  const draw = queue.next();
  queue.miss(draw);
  const load = queue.next();
  load.stop = "evaluation-error";
  queue.miss(queue.next());
  assert.equal(queue.next(), undefined);
  assert.equal(queue.outcome, "search-incomplete");
  queue.advance();
  assert.ok(queue.areas.every(a => !a.stop && !a.misses));
  load.stop = "no-hypothesis";
  queue.miss(draw);
  queue.miss(draw);
  assert.equal(queue.outcome, "search-plateau");
});

test("a suite improvement cannot hide a regression in a guarded operation", () => {
  const evaluator = new Evaluation({ exploration: { regressionLimits: { drawMs: 10 } } });
  const samples = (values) => values.map(drawMs => ({ secondary: { drawMs } }));
  assert.match(evaluator.regressionFailure({ before: samples([100, 101, 99]), after: samples([113, 115, 112]) }), /drawMs/);
  assert.equal(evaluator.regressionFailure({ before: samples([100, 101, 99]), after: samples([110, 110, 200]) }), undefined);
});
