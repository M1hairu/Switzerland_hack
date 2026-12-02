import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compare } from "../src/rpc-quorum.mjs";

const row = (index, stateRoot, status) => ({ index, stateRoot, status });

const snap = [
  row(1, "aa", "BATCH_STATUS_FINALIZED"),
  row(2, "bb", "BATCH_STATUS_PENDING"),
];

test("identical snapshots are ok", () => {
  assert.equal(compare(snap, snap.map((r) => ({ ...r }))), "ok");
});

test("identical snapshots in a different order are ok", () => {
  assert.equal(compare(snap, [...snap].reverse()), "ok");
});

test("a different stateRoot at a shared index is hold", () => {
  const right = snap.map((r) => (r.index === 1 ? { ...r, stateRoot: "cc" } : { ...r }));
  assert.equal(compare(snap, right), "hold");
});

test("a different status at a shared index is hold", () => {
  const right = snap.map((r) => (r.index === 2 ? { ...r, status: "BATCH_STATUS_REJECTED" } : { ...r }));
  assert.equal(compare(snap, right), "hold");
});

test("an index present only on the left is hold", () => {
  assert.equal(compare(snap, [snap[0]]), "hold");
});

test("an index present only on the right is hold", () => {
  assert.equal(compare([snap[0]], snap), "hold");
});

test("matching shared indexes plus an index on one side is hold", () => {
  assert.equal(compare([snap[0]], [{ ...snap[0] }, snap[1]]), "hold");
});

test("two empty snapshots are ok", () => {
  assert.equal(compare([], []), "ok");
});

test("one empty snapshot against a batch is hold", () => {
  assert.equal(compare([], snap), "hold");
  assert.equal(compare(snap, []), "hold");
});

test("a root that differs only by case is hold", () => {
  assert.equal(
    compare([row(1, "ab", "BATCH_STATUS_FINALIZED")], [row(1, "AB", "BATCH_STATUS_FINALIZED")]),
    "hold",
  );
});

test("a root that differs only by surrounding space is hold", () => {
  assert.equal(
    compare([row(1, "aa", "BATCH_STATUS_FINALIZED")], [row(1, " aa", "BATCH_STATUS_FINALIZED")]),
    "hold",
  );
});

test("numeric and string forms of the same index match", () => {
  assert.equal(
    compare([row(3, "dd", "BATCH_STATUS_FINALIZED")], [row("3", "dd", "BATCH_STATUS_FINALIZED")]),
    "ok",
  );
});

test("a conflicting duplicate index inside one snapshot is hold", () => {
  const firstWins = [row(1, "zz", "BATCH_STATUS_FINALIZED"), row(1, "aa", "BATCH_STATUS_FINALIZED")];
  const lastWins = [row(1, "aa", "BATCH_STATUS_FINALIZED"), row(1, "zz", "BATCH_STATUS_FINALIZED")];
  const other = [row(1, "aa", "BATCH_STATUS_FINALIZED")];
  assert.equal(compare(firstWins, other), "hold");
  assert.equal(compare(lastWins, other), "hold");
  assert.equal(compare(other, firstWins), "hold");
});

test("a duplicate index with the same root and a different status is hold", () => {
  const left = [
    row(1, "aa", "BATCH_STATUS_PENDING"),
    row(1, "aa", "BATCH_STATUS_FINALIZED"),
  ];
  assert.equal(compare(left, [row(1, "aa", "BATCH_STATUS_FINALIZED")]), "hold");
  assert.equal(compare(left, [row(1, "aa", "BATCH_STATUS_PENDING")]), "hold");
});

test("repeated identical rows for one index are ok", () => {
  const left = [row(1, "aa", "BATCH_STATUS_FINALIZED"), row(1, "aa", "BATCH_STATUS_FINALIZED")];
  assert.equal(compare(left, [row(1, "aa", "BATCH_STATUS_FINALIZED")]), "ok");
});

test("compare does not open a socket", () => {
  const src = readFileSync(new URL("../src/rpc-quorum.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /node:(net|http|https|dgram|tls)/);
  assert.doesNotMatch(src, /\b(fetch|WebSocket|createConnection|request)\s*\(/);
});
