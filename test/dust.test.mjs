import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDust } from "../src/dust.mjs";

test("zero is refused under the default 1000n minimum", () => {
  assert.deepEqual(checkDust({ amountUqor: 0n }), {
    ok: false,
    reason: "dust: amount is below the minimum",
  });
});

test("one uQOR under the default minimum is refused", () => {
  assert.deepEqual(checkDust({ amountUqor: 999n }), {
    ok: false,
    reason: "dust: amount is below the minimum",
  });
});

test("the default minimum itself is accepted", () => {
  assert.deepEqual(checkDust({ amountUqor: 1000n }), {
    ok: true,
    reason: "amount meets the minimum",
  });
});

test("an amount above the default minimum is accepted", () => {
  assert.deepEqual(checkDust({ amountUqor: 1001n }), {
    ok: true,
    reason: "amount meets the minimum",
  });
});

test("a negative amount is refused", () => {
  assert.equal(checkDust({ amountUqor: -1n }).ok, false);
  assert.equal(checkDust({ amountUqor: -1n, minUqor: 0n }).ok, false);
});

test("a configured minimum refuses below it and accepts the minimum", () => {
  assert.equal(checkDust({ amountUqor: 49n, minUqor: 50n }).ok, false);
  assert.deepEqual(checkDust({ amountUqor: 50n, minUqor: 50n }), {
    ok: true,
    reason: "amount meets the minimum",
  });
  assert.equal(checkDust({ amountUqor: 51n, minUqor: 50n }).ok, true);
});

test("a zero minimum accepts a zero amount", () => {
  assert.equal(checkDust({ amountUqor: 0n, minUqor: 0n }).ok, true);
});

test("a negative minimum throws before the amount is judged", () => {
  assert.throws(() => checkDust({ amountUqor: 5n, minUqor: -1n }), /negative/);
  assert.throws(() => checkDust({ amountUqor: -10n, minUqor: -1n }), /negative/);
});

test("a missing or non-bigint amount throws instead of passing", () => {
  assert.throws(() => checkDust({}), /bigint/);
  assert.throws(() => checkDust({ amountUqor: 1000 }), /bigint/);
});
