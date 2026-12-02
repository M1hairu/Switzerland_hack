import test from "node:test";
import assert from "node:assert/strict";
import { scan } from "../src/nonce-gap.mjs";

const tx = (account, nonce, seq) => ({ account, nonce, seq });

test("nonces 0, 1, 3 report a gap at 2", () => {
  const report = scan([
    tx("ana", 0n, 1),
    tx("ana", 1n, 2),
    tx("ana", 3n, 4),
  ]);
  assert.deepEqual(report.gaps, [{ account: "ana", nonce: 2n }]);
  assert.deepEqual(report.collisions, []);
});

test("two txs with nonce 1 report a collision", () => {
  const report = scan([
    tx("ana", 1n, 8),
    tx("ana", 1n, 9),
  ]);
  assert.deepEqual(report.collisions, [{ account: "ana", nonce: 1n, seqs: [8, 9] }]);
  assert.deepEqual(report.gaps, [{ account: "ana", nonce: 0n }]);
});

test("nonces 0, 1, 2 report nothing", () => {
  const report = scan([
    tx("ana", 0n, 7),
    tx("ana", 1n, 8),
    tx("ana", 2n, 9),
  ]);
  assert.deepEqual(report, { gaps: [], collisions: [] });
});

test("arrival order does not hide the hole at 2", () => {
  const report = scan([
    tx("ana", 3n, 30),
    tx("ana", 0n, 10),
    tx("ana", 1n, 20),
  ]);
  assert.deepEqual(report.gaps, [{ account: "ana", nonce: 2n }]);
  assert.deepEqual(report.collisions, []);
});

test("a hole at 1 and the holes under a lone high nonce are all reported", () => {
  assert.deepEqual(scan([tx("ana", 0n, 1), tx("ana", 2n, 2)]).gaps, [
    { account: "ana", nonce: 1n },
  ]);
  assert.deepEqual(scan([tx("ana", 2n, 1), tx("ana", 5n, 2)]).gaps, [
    { account: "ana", nonce: 0n },
    { account: "ana", nonce: 1n },
    { account: "ana", nonce: 3n },
    { account: "ana", nonce: 4n },
  ]);
});

test("one account's nonce does not fill another's gap or count as its collision", () => {
  const report = scan([
    tx("ana", 0n, 1),
    tx("ana", 1n, 2),
    tx("ana", 3n, 3),
    tx("ben", 1n, 4),
    tx("ben", 2n, 5),
    tx("ben", 0n, 6),
  ]);
  assert.deepEqual(report.gaps, [{ account: "ana", nonce: 2n }]);
  assert.deepEqual(report.collisions, []);
});

test("a collision lists every seq of that account and nonce, in the order seen", () => {
  const report = scan([
    tx("ben", 0n, 1),
    tx("ana", 4n, 10),
    tx("ana", 4n, 12),
    tx("ana", 4n, 11),
    tx("ben", 0n, 2),
    tx("ana", 0n, 13),
    tx("ana", 1n, 14),
    tx("ana", 2n, 15),
    tx("ana", 3n, 16),
  ]);
  assert.deepEqual(report.collisions, [
    { account: "ben", nonce: 0n, seqs: [1, 2] },
    { account: "ana", nonce: 4n, seqs: [10, 12, 11] },
  ]);
  assert.deepEqual(report.gaps, []);
});

test("no transactions report nothing", () => {
  assert.deepEqual(scan([]), { gaps: [], collisions: [] });
});

test("a number or negative nonce throws TypeError", () => {
  assert.throws(() => scan([tx("ana", 0, 1), tx("ana", 1, 2)]), TypeError);
  assert.throws(() => scan([tx("ana", -1n, 1)]), TypeError);
});

test("a nonce far past the tx count throws RangeError instead of hanging", () => {
  assert.throws(() => scan([tx("ana", 2n ** 63n, 1)]), RangeError);
  assert.throws(() => scan([tx("ana", 5_000_000n, 1)]), RangeError);
});
