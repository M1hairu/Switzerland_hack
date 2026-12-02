import { test } from "node:test";
import assert from "node:assert/strict";
import { inOrder } from "../src/order.mjs";

test("inOrder is true for a contiguous step-1 run, including empty and a single integer", () => {
  assert.equal(inOrder([]), true);
  assert.equal(inOrder([1]), true);
  assert.equal(inOrder([1, 2, 3]), true);
  assert.equal(inOrder([4, 5, 6]), true);
  assert.equal(inOrder([-2, -1, 0, 1]), true);
  assert.equal(inOrder([0, 1]), true);
});

test("inOrder is false when the claimed list is reordered, repeated, or gapped", () => {
  assert.equal(inOrder([1, 3, 2]), false);
  assert.equal(inOrder([1, 1, 2]), false);
  assert.equal(inOrder([1, 1]), false);
  assert.equal(inOrder([3, 2, 1]), false);
  assert.equal(inOrder([1, 3]), false);
  assert.equal(inOrder([1, 2, 4]), false);
  assert.equal(inOrder([1, 2, 2]), false);
  assert.equal(inOrder([1, 2, 4, 3]), false);
  assert.equal(inOrder([8, 9, 11]), false);
});

test("inOrder throws on a non-integer element", () => {
  for (const bad of [1.5, "1", null, undefined, NaN, Infinity, -Infinity, 1n, true, {}, []]) {
    assert.throws(() => inOrder([bad]), /integer/);
    assert.throws(() => inOrder([1, bad, 3]), /integer/);
  }
  assert.throws(() => inOrder([1, 2.0, 3.1]), /integer/);
});

test("inOrder throws when the argument is not an array", () => {
  for (const bad of [null, undefined, "123", 1, 1n, {}, true]) {
    assert.throws(() => inOrder(bad), /array/);
  }
});
