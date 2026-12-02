import { test } from "node:test";
import assert from "node:assert/strict";
import { claim } from "../src/lp-claim.mjs";

// Deadline height is agreedAtHeight + deadlineBlocks.
// A claim is refused while nowHeight is strictly below that height.
const agreed = {
  withdrawalSeq: 7,
  user: "qor1user",
  lp: "qor1lp",
  amountUqor: 1_000_000n,
  agreedAtHeight: 100,
  deadlineBlocks: 10,
};

const matching = { amountUqor: 1_000_000n, user: "qor1user", withdrawalSeq: 7 };

test("no claim before the deadline, even when the receipt is missing", () => {
  assert.deepEqual(claim({ ...agreed, nowHeight: 109, receipt: null }), { claim: false });
});

test("no claim before the deadline when the receipt names a different seq", () => {
  const receipt = { ...matching, withdrawalSeq: 8 };
  assert.deepEqual(claim({ ...agreed, nowHeight: 109, receipt }), { claim: false });
});

test("no claim when the receipt matches amount, user and seq", () => {
  assert.deepEqual(claim({ ...agreed, nowHeight: 110, receipt: matching }), { claim: false });
  assert.deepEqual(claim({ ...agreed, nowHeight: 500, receipt: matching }), { claim: false });
});

test("claim when the deadline has passed and the receipt is missing", () => {
  const onDeadline = claim({ ...agreed, nowHeight: 110, receipt: null });
  assert.equal(onDeadline.claim, true);
  assert.match(onDeadline.reason, /missing/);
  const later = claim({ ...agreed, nowHeight: 111, receipt: null });
  assert.equal(later.claim, true);
  assert.match(later.reason, /missing/);
});

test("claim when the deadline has passed and the receipt names a different seq", () => {
  const receipt = { ...matching, withdrawalSeq: 9 };
  const r = claim({ ...agreed, nowHeight: 120, receipt });
  assert.equal(r.claim, true);
  assert.match(r.reason, /seq/);
});

test("claim when the deadline has passed and the receipt amount or user differs", () => {
  const amount = claim({
    ...agreed,
    nowHeight: 110,
    receipt: { ...matching, amountUqor: 1n },
  });
  assert.equal(amount.claim, true);
  const user = claim({
    ...agreed,
    nowHeight: 110,
    receipt: { ...matching, user: "qor1other" },
  });
  assert.equal(user.claim, true);
});

test("a matching receipt with number/bigint mixed types is not a claim", () => {
  const receipt = { amountUqor: 1_000_000, user: "qor1user", withdrawalSeq: 7n };
  assert.deepEqual(claim({ ...agreed, nowHeight: 110, receipt }), { claim: false });
  assert.deepEqual(claim({ ...agreed, agreedAtHeight: 100n, nowHeight: 110, receipt }), { claim: false });
});
