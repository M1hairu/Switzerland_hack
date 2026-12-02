// Credit note bound to an earlier payment (#80). The amount cannot exceed that payment,
// and a seq that is not in the payment list is refused. Two notes against one payment
// are judged separately: only a note that is itself over the original is refused for
// that, and a sum that goes over it is a warning.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCredit } from "../src/credit-note.mjs";

const pay = (seq, amountUqor) => ({ seq, amountUqor });

test("an amount equal to the original payment is accepted", () => {
  assert.deepEqual(
    checkCredit({
      note: { originalSeq: 3n, amountUqor: 100n },
      payments: [pay(3n, 100n)],
    }),
    { ok: true },
  );
});

test("an amount one below the original is accepted", () => {
  assert.deepEqual(
    checkCredit({
      note: { originalSeq: 3n, amountUqor: 99n },
      payments: [pay(3n, 100n)],
    }),
    { ok: true },
  );
});

test("an amount one above the original is refused", () => {
  assert.deepEqual(
    checkCredit({
      note: { originalSeq: 3n, amountUqor: 101n },
      payments: [pay(3n, 100n)],
    }),
    { ok: false, reason: "exceeds original" },
  );
});

test("a credit aimed at a seq that is not in the payments is refused", () => {
  assert.deepEqual(
    checkCredit({
      note: { originalSeq: 9n, amountUqor: 1n },
      payments: [pay(3n, 100n), pay(4n, 100n)],
    }),
    { ok: false, reason: "missing seq" },
  );
  assert.deepEqual(
    checkCredit({
      note: { originalSeq: 3n, amountUqor: 1n },
      payments: [],
    }),
    { ok: false, reason: "missing seq" },
  );
});

test("a zero or negative amount is refused", () => {
  assert.deepEqual(
    checkCredit({
      note: { originalSeq: 3n, amountUqor: 0n },
      payments: [pay(3n, 100n)],
    }),
    { ok: false, reason: "amount must be positive" },
  );
  assert.deepEqual(
    checkCredit({
      note: { originalSeq: 3n, amountUqor: -1n },
      payments: [pay(3n, 100n)],
    }),
    { ok: false, reason: "amount must be positive" },
  );
});

test("the original must be a different seq from the credit note itself", () => {
  assert.deepEqual(
    checkCredit({
      note: { seq: 3n, originalSeq: 3n, amountUqor: 10n },
      payments: [pay(3n, 100n)],
    }),
    { ok: false, reason: "original must be a different seq" },
  );
  assert.deepEqual(
    checkCredit({
      note: { seq: 8n, originalSeq: 3n, amountUqor: 100n },
      payments: [pay(3n, 100n)],
    }),
    { ok: true },
  );
});

test("a number seq matches a bigint originalSeq", () => {
  assert.deepEqual(
    checkCredit({
      note: { originalSeq: 3n, amountUqor: 5n },
      payments: [pay(3, 5n)],
    }),
    { ok: true },
  );
});

test("a non-bigint amount is refused before the cap is applied", () => {
  assert.deepEqual(
    checkCredit({
      note: { originalSeq: 3n, amountUqor: 5 },
      payments: [pay(3n, 100n)],
    }),
    { ok: false, reason: "amount must be a bigint" },
  );
});

test("a negative or non-numeric originalSeq is a missing seq", () => {
  assert.deepEqual(
    checkCredit({
      note: { originalSeq: -1n, amountUqor: 1n },
      payments: [pay(3n, 100n)],
    }),
    { ok: false, reason: "missing seq" },
  );
});

test("two notes that each fit but sum over the original are both accepted with a warning", () => {
  assert.deepEqual(
    checkCredit({
      notes: [
        { originalSeq: 3n, amountUqor: 60n },
        { originalSeq: 3n, amountUqor: 60n },
      ],
      payments: [pay(3n, 100n)],
    }),
    [
      { ok: true, warning: "sum exceeds original" },
      { ok: true, warning: "sum exceeds original" },
    ],
  );
});

test("a sum equal to the original carries no warning", () => {
  assert.deepEqual(
    checkCredit({
      notes: [
        { originalSeq: 3n, amountUqor: 40n },
        { originalSeq: 3n, amountUqor: 60n },
      ],
      payments: [pay(3n, 100n)],
    }),
    [{ ok: true }, { ok: true }],
  );
});

test("only the note that itself exceeds is refused; the other is warned because the sum is over", () => {
  assert.deepEqual(
    checkCredit({
      notes: [
        { originalSeq: 3n, amountUqor: 101n },
        { originalSeq: 3n, amountUqor: 10n },
      ],
      payments: [pay(3n, 100n)],
    }),
    [
      { ok: false, reason: "exceeds original", warning: "sum exceeds original" },
      { ok: true, warning: "sum exceeds original" },
    ],
  );
});

test("an amount equal to the original stays accepted when a second note pushes the sum over", () => {
  assert.deepEqual(
    checkCredit({
      notes: [
        { originalSeq: 3n, amountUqor: 100n },
        { originalSeq: 3n, amountUqor: 1n },
      ],
      payments: [pay(3n, 100n)],
    }),
    [
      { ok: true, warning: "sum exceeds original" },
      { ok: true, warning: "sum exceeds original" },
    ],
  );
});

test("notes aimed at different payments do not share a sum", () => {
  assert.deepEqual(
    checkCredit({
      notes: [
        { originalSeq: 3n, amountUqor: 80n },
        { originalSeq: 4n, amountUqor: 80n },
      ],
      payments: [pay(3n, 100n), pay(4n, 100n)],
    }),
    [{ ok: true }, { ok: true }],
  );
});

test("a same-seq note is not added into the sum of a valid credit", () => {
  assert.deepEqual(
    checkCredit({
      notes: [
        { seq: 3n, originalSeq: 3n, amountUqor: 80n },
        { originalSeq: 3n, amountUqor: 30n },
      ],
      payments: [pay(3n, 100n)],
    }),
    [
      { ok: false, reason: "original must be a different seq" },
      { ok: true },
    ],
  );
});
