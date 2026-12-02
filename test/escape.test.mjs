import { test } from "node:test";
import assert from "node:assert/strict";
import { takeOverDecision, takeOverPlanMatches, standingFraud } from "../src/escape.mjs";

// Defaults: inbox head #18, the live batches consumed up to #16, the oldest unbatched post landed
// at block 1000, now is block 1200, take over after 120 blocks.
const base = { head: 18, consumed: 16, oldestPendingHeight: 1000, tipHeight: 1200, stallBlocks: 120, unresolvedFraud: false };

test("T18: the operator has stalled past the limit: take over", () => {
  assert.deepEqual(takeOverDecision(base), { takeOver: true, reason: "posts #17..#18 unbatched for 200 blocks (limit 120)" });
});

test("nothing pending: never take over", () => {
  assert.equal(takeOverDecision({ ...base, head: 16 }).takeOver, false);
  assert.equal(takeOverDecision({ ...base, head: 16 }).reason, "nothing pending");
});

test("the operator still has time: wait, and say how long", () => {
  const d = takeOverDecision({ ...base, tipHeight: 1119 });
  assert.equal(d.takeOver, false);
  assert.equal(d.reason, "operator has 1 more blocks");
});

test("exactly at the limit counts as stalled", () => {
  assert.equal(takeOverDecision({ ...base, tipHeight: 1120 }).takeOver, true);
});

test("a fraudulent batch is still standing: challenge it first, never build on top of it", () => {
  const d = takeOverDecision({ ...base, unresolvedFraud: true });
  assert.equal(d.takeOver, false);
  assert.equal(d.reason, "a wrong batch is still standing: challenge first");
});

test("the oldest pending post height is unknown (index not caught up): wait", () => {
  assert.equal(takeOverDecision({ ...base, oldestPendingHeight: undefined }).takeOver, false);
});

const key = (b) => `${b.batchIndex}@${b.submittedAt}`;
test("standing fraud: judged on the chain's current listing", () => {
  const wrong = { batchIndex: 5, submittedAt: 100, status: "submitted" };
  const verdicts = new Map([[key(wrong), { valid: false }]]);
  assert.equal(standingFraud([wrong], verdicts, key), true, "a wrong batch still standing blocks the take-over");
  assert.equal(standingFraud([{ ...wrong, status: "rejected" }], verdicts, key), false, "rejected: no longer standing");
  assert.equal(standingFraud([{ batchIndex: 5, submittedAt: 140, status: "submitted" }], verdicts, key), false, "index reused by an honest batch: the old verdict does not linger");
  assert.equal(standingFraud([{ ...wrong, status: "finalized" }], verdicts, key), true, "a wrong batch that went final still counts");
});

test("takeover requires the original inbox prefix after planning", () => {
  const before = { consumedSequence: 16, consumedAcc: "a" };
  const plan = { input: { inboxEnd: 18n }, entries: [{}, {}] };
  assert.equal(takeOverPlanMatches(before, { ...before, headSequence: 20 }, plan), true);
  assert.equal(takeOverPlanMatches(before, { ...before, consumedSequence: 17 }, plan), false);
  assert.equal(takeOverPlanMatches(before, { ...before, consumedAcc: "b" }, plan), false);
  assert.equal(takeOverPlanMatches(before, before, { ...plan, entries: [{}] }), false);
});
