import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPlan } from "../src/batch-policy.mjs";

const refuse = (plan, pattern) => assert.throws(() => checkPlan(plan), pattern);

test("a contiguous range is accepted, once, in order", () => {
  const included = [11, 12, 13];
  const out = checkPlan({ fromSeq: 10, toSeq: 13, included });
  assert.deepEqual(out, { ok: true, fromSeq: 10, toSeq: 13, included: [11, 12, 13] });
  included.push(99);
  assert.deepEqual(out.included, [11, 12, 13], "the result does not alias the caller's list");
  assert.equal(out instanceof Promise, false);
});

test("a single next sequence and a longer prefix are accepted", () => {
  assert.deepEqual(checkPlan({ fromSeq: 4, toSeq: 5, included: [5] }), { ok: true, fromSeq: 4, toSeq: 5, included: [5] });
  assert.deepEqual(
    checkPlan({ fromSeq: 0, toSeq: 5, included: [1, 2, 3, 4, 5] }).included,
    [1, 2, 3, 4, 5],
  );
});

test("an empty range is accepted only with an empty list", () => {
  assert.deepEqual(checkPlan({ fromSeq: 7, toSeq: 7, included: [] }), { ok: true, fromSeq: 7, toSeq: 7, included: [] });
  assert.deepEqual(checkPlan({ fromSeq: 0, toSeq: 0, included: [] }).ok, true);
});

test("a gap is refused", () => {
  refuse({ fromSeq: 10, toSeq: 13, included: [11, 13] }, /gap/);
  refuse({ fromSeq: 10, toSeq: 13, included: [11, 12, 14] }, /gap[\s\S]*13/);
  refuse({ fromSeq: 10, toSeq: 13, included: [12, 13, 14] }, /gap[\s\S]*11/);
  refuse({ fromSeq: 4, toSeq: 6, included: [] }, /gap/);
});

test("a repeat is refused", () => {
  refuse({ fromSeq: 10, toSeq: 13, included: [11, 12, 12] }, /repeat[\s\S]*12/);
  refuse({ fromSeq: 10, toSeq: 12, included: [11, 11] }, /repeat/);
  refuse({ fromSeq: 10, toSeq: 13, included: [11, 13, 13] }, /repeat/);
});

test("a reversal is refused", () => {
  refuse({ fromSeq: 10, toSeq: 13, included: [13, 12, 11] }, /reversal/);
  refuse({ fromSeq: 10, toSeq: 12, included: [12, 11] }, /reversal/);
  refuse({ fromSeq: 10, toSeq: 13, included: [11, 13, 12] }, /reversal/);
});

test("a range that starts before fromSeq+1 is refused", () => {
  refuse({ fromSeq: 10, toSeq: 12, included: [9, 10] }, /expected sequence 11/);
});

test("an empty range that still lists a sequence is refused", () => {
  refuse({ fromSeq: 7, toSeq: 7, included: [8] }, /extra/);
  refuse({ fromSeq: 10, toSeq: 13, included: [11, 12, 13, 14] }, /extra/);
});

test("toSeq before fromSeq is refused, even with an empty list", () => {
  refuse({ fromSeq: 5, toSeq: 4, included: [] }, /before/);
  refuse({ fromSeq: 5, toSeq: 3, included: [4, 5] }, /before/);
});

test("sequences must be integers and included must be a list", () => {
  refuse({ fromSeq: 1.5, toSeq: 2, included: [] }, /fromSeq is not an integer/);
  refuse({ fromSeq: 0, toSeq: 1.5, included: [] }, /toSeq is not an integer/);
  refuse({ fromSeq: 0, toSeq: 1, included: [1.2] }, /included\[0\] is not an integer/);
  refuse({ fromSeq: 0, toSeq: 1, included: ["1"] }, /included\[0\] is not an integer/);
  refuse({ fromSeq: 0, toSeq: 0, included: null }, /included must be a list/);
  refuse({ fromSeq: 0, toSeq: 1, included: 1 }, /included must be a list/);
});
