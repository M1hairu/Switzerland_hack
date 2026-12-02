import { test } from "node:test";
import assert from "node:assert/strict";
import { toCards } from "../web/batch-stack.js";

const root = "0123456789abcdef0123456789abcdef";
test("status mapping, vivid flag, root shortening, order", () => {
  const cards = toCards([
    { index: 1, status: "BATCH_STATUS_REJECTED", root, inboxStart: 0, inboxEnd: 3, submittedAt: 90 },
    { index: 0, status: "BATCH_STATUS_FINALIZED", root, inboxStart: 0, inboxEnd: 3, submittedAt: 80 },
    { index: 2, status: "BATCH_STATUS_SUBMITTED", root, submittedAt: 95 },
  ]);
  assert.deepEqual(cards.map((c) => c.status), ["final", "rejected", "pending"]);
  assert.deepEqual(cards.map((c) => c.vivid), [false, true, false]);
  assert.equal(cards[0].short, "012345…cdef");
  assert.equal(cards[0].inbox, "0→3");
  assert.equal(cards[0].height, 80);
});
test("empty and missing root", () => {
  assert.deepEqual(toCards([]), []);
  assert.equal(toCards([{ index: 0, status: "FINALIZED" }])[0].short, "");
});
