import { test } from "node:test";
import assert from "node:assert/strict";
import { equivocations } from "../src/equivocation.mjs";

const A = "aa".repeat(32);
const B = "bb".repeat(32);
const C = "cc".repeat(32);

test("same index and two different state roots reports both heights", () => {
  const found = equivocations([
    { index: 4, height: 100, stateRoot: A },
    { index: 4, height: 140, stateRoot: B },
  ]);
  assert.deepEqual(found, [{ index: 4, heights: [100, 140], stateRoots: [A, B] }]);
});

test("same index and the same state root is quiet", () => {
  assert.deepEqual(equivocations([
    { index: 4, height: 100, stateRoot: A },
    { index: 4, height: 140, stateRoot: A },
  ]), []);
});

test("an identical anchor repeated at the same height is not equivocation", () => {
  assert.deepEqual(equivocations([
    { index: 4, height: 100, stateRoot: A },
    { index: 4, height: 100, stateRoot: A },
  ]), []);
});

test("same height with two different roots reports both heights", () => {
  const found = equivocations([
    { index: 4, height: 100, stateRoot: A },
    { index: 4, height: 100, stateRoot: B },
  ]);
  assert.deepEqual(found, [{ index: 4, heights: [100, 100], stateRoots: [A, B] }]);
});

test("a repeated identical anchor does not add an extra height next to a real split", () => {
  const found = equivocations([
    { index: 4, height: 100, stateRoot: A },
    { index: 4, height: 100, stateRoot: A },
    { index: 4, height: 180, stateRoot: B },
  ]);
  assert.deepEqual(found, [{ index: 4, heights: [100, 180], stateRoots: [A, B] }]);
});

test("three different roots at one index lists every height", () => {
  const found = equivocations([
    { index: 4, height: 1, stateRoot: A },
    { index: 4, height: 2, stateRoot: B },
    { index: 4, height: 3, stateRoot: C },
  ]);
  assert.deepEqual(found, [{ index: 4, heights: [1, 2, 3], stateRoots: [A, B, C] }]);
});

test("a quiet index is omitted and every split index is reported", () => {
  const found = equivocations([
    { index: 1, height: 10, stateRoot: A },
    { index: 1, height: 11, stateRoot: B },
    { index: 2, height: 12, stateRoot: A },
    { index: 2, height: 13, stateRoot: A },
    { index: 3, height: 20, stateRoot: A },
    { index: 3, height: 21, stateRoot: C },
  ]);
  assert.deepEqual(found, [
    { index: 1, heights: [10, 11], stateRoots: [A, B] },
    { index: 3, heights: [20, 21], stateRoots: [A, C] },
  ]);
});

test("a rejected anchor and the honest resubmission at the same index are quiet", () => {
  assert.deepEqual(equivocations([
    { index: 1, height: 10, stateRoot: A, rejected: true },
    { index: 1, height: 20, stateRoot: B },
  ]), []);
});

test("two non-rejected roots at one index still alarm next to a rejected one", () => {
  const found = equivocations([
    { index: 1, height: 10, stateRoot: A, rejected: true },
    { index: 1, height: 20, stateRoot: B },
    { index: 1, height: 30, stateRoot: C },
  ]);
  assert.deepEqual(found, [{ index: 1, heights: [20, 30], stateRoots: [B, C] }]);
});
