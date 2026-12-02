import { test } from "node:test";
import assert from "node:assert/strict";
import { runBench, classify } from "../scripts/detect-bench.mjs";

test("fixture bench: every case is classified as labelled, unavailable data is indeterminate", () => {
  const out = runBench();
  const by = Object.fromEntries(out.rows.map((r) => [r.name, r.got]));
  assert.deepEqual(by, {
    "matching roots": "match",
    "state-root mismatch": "mismatch",
    "withdrawals-root mismatch": "mismatch",
    "unavailable inbox data": "indeterminate",
  });
  assert.equal(out.misses, 0);
  assert.equal(out.falseAlarms, 0);
  assert.equal(out.indeterminate, 1);
  assert.equal(out.wrong, 0);
});

test("classify never turns silence or errors into a match", () => {
  assert.equal(classify(""), "indeterminate");
  assert.equal(classify("  (sync error: x)"), "indeterminate");
});

test("miss and false-alarm counters count what they say", () => {
  const miss = runBench([{ name: "m", label: "fraud", expect: "mismatch", state: "honest", wroot: "honest", inbox: "ok" }]);
  assert.equal(miss.misses, 1);
  assert.equal(miss.wrong, 1);
  const alarm = runBench([{ name: "a", label: "honest", expect: "match", state: "bad", wroot: "honest", inbox: "ok" }]);
  assert.equal(alarm.falseAlarms, 1);
  assert.equal(alarm.misses, 0);
});
