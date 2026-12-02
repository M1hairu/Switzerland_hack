import test from "node:test";
import assert from "node:assert/strict";
import { toRings } from "../web/tower.js";

const B = [
  { index: 2, status: "PENDING", root: "0xcccccccccccccccccccc", submittedAt: 30, inboxStart: 8, inboxEnd: 11 },
  { index: 0, status: "FINALIZED", root: "0xaaaaaaaaaaaaaaaaaaaa", submittedAt: 10, inboxStart: 0, inboxEnd: 1 },
  { index: 1, status: "REJECTED", root: "0xbbbbbbbbbbbbbbbbbbbb", submittedAt: 20, inboxStart: 2, inboxEnd: 7 },
];

test("rings are ordered batch 0 (bottom) to newest (top)", () => {
  assert.deepEqual(toRings(B).map((r) => r.index), [0, 1, 2]);
});
test("radius scales with the inbox entry count, within (0,1]", () => {
  const r = toRings(B);
  assert.deepEqual(r.map((x) => x.count), [2, 6, 4]);
  assert.equal(r[1].radius, 1);
  assert.ok(r[0].radius < r[2].radius && r[2].radius < r[1].radius && r[0].radius > 0);
});
test("flags: rejected, newest, final", () => {
  const r = toRings(B);
  assert.deepEqual(r.map((x) => x.rejected), [false, true, false]);
  assert.deepEqual(r.map((x) => x.newest), [false, false, true]);
  assert.deepEqual(r.map((x) => x.final), [true, false, false]);
});
test("dots are labelled with the inbox sequence numbers", () => {
  assert.deepEqual(toRings(B)[2].labels, [8, 9, 10, 11]);
  assert.deepEqual(toRings(B)[0].labels, [0, 1]);
});
test("batch without inbox range gets one dot-less ring; empty input is empty", () => {
  const r = toRings([{ index: 0, status: "FINALIZED", root: "0x1" }]);
  assert.equal(r[0].count, 0); assert.deepEqual(r[0].labels, []); assert.ok(r[0].radius > 0);
  assert.deepEqual(toRings(undefined), []);
});
test("long ranges are capped so the ring stays legible", () => {
  const r = toRings([{ index: 0, status: "PENDING", root: "0x1", inboxStart: 0, inboxEnd: 499 }]);
  assert.equal(r[0].count, 500); assert.ok(r[0].labels.length <= 24); assert.equal(r[0].labels[0], 0);
});
