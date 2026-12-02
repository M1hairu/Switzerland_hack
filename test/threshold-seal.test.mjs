import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { split, reconstruct } from "../src/threshold-seal.mjs";

const eq = (a, b) => assert.deepEqual(Buffer.from(a), Buffer.from(b));

/** 64-byte dealer randomness: block0 at [0,32), block1 at [32,64). */
function random32x2(b0, b1) {
  const r = new Uint8Array(64);
  if (b0 !== undefined) r[0] = b0;
  if (b1 !== undefined) r[32] = b1;
  return r;
}

test("split evaluates one GF(256)/0x11b polynomial per byte at x = 1, 2, 3", () => {
  // f(z) = 0x57 + 0x83·z. 0x83·2 reduces by 0x11b, so the x=2 share is not a plain shift.
  const key = new Uint8Array(32);
  key[0] = 0x57;
  const shares = split(key, random32x2(0x83, 0x00));
  assert.deepEqual(shares.map((s) => s.x), [1, 2, 3]);
  assert.deepEqual(shares.map((s) => s.y[0]), [0xd4, 0x4a, 0xc9]);
  for (const s of shares) {
    assert.equal(s.y.length, 32);
    for (let i = 1; i < 32; i++) assert.equal(s.y[i], 0, `x=${s.x} byte ${i}`);
  }
  // The second block is the other addend of the coefficient. Alone it is the same polynomial.
  const fromSecond = split(key, random32x2(0x00, 0x83));
  assert.deepEqual(fromSecond.map((s) => s.y[0]), [0xd4, 0x4a, 0xc9]);
  // Both blocks together: coefficient 0x83 XOR 0x01 = 0x82, and 0x82·2 also reduces.
  const both = split(key, random32x2(0x83, 0x01));
  assert.deepEqual(both.map((s) => s.y[0]), [0xd5, 0x48, 0xca]);
});

test("any pair of shares reconstructs the content key", () => {
  const key = randomBytes(32);
  const shares = split(key, randomBytes(64));
  const pairs = [[0, 1], [0, 2], [1, 2], [2, 0], [1, 0], [2, 1]];
  for (const [i, j] of pairs) eq(reconstruct([shares[i], shares[j]]), key);
  eq(reconstruct([shares[2], shares[0], shares[1]]), key);
});

test("split is deterministic given the randomness", () => {
  const key = randomBytes(32);
  const random = randomBytes(64);
  const a = split(key, random);
  const b = split(key, random);
  assert.deepEqual(a.map((s) => [s.x, Buffer.from(s.y).toString("hex")]), b.map((s) => [s.x, Buffer.from(s.y).toString("hex")]));
  const nudged = new Uint8Array(random);
  nudged[40] ^= 1;
  const c = split(key, nudged);
  assert.notEqual(Buffer.from(a[1].y).toString("hex"), Buffer.from(c[1].y).toString("hex"));
  eq(reconstruct([c[0], c[2]]), key);
});

test("one share is refused and does not determine the key", () => {
  const y = randomBytes(32);
  const c1 = randomBytes(32);
  const c2 = new Uint8Array(c1);
  c2[0] ^= 0xff;
  const key1 = new Uint8Array(32);
  const key2 = new Uint8Array(32);
  const r1 = new Uint8Array(64);
  const r2 = new Uint8Array(64);
  for (let i = 0; i < 32; i++) {
    // With the second block zero, the x=1 share is key XOR coefficient.
    key1[i] = y[i] ^ c1[i];
    key2[i] = y[i] ^ c2[i];
    r1[i] = c1[i];
    r2[i] = c2[i];
  }
  const a = split(key1, r1);
  const b = split(key2, r2);
  eq(a[0].y, y);
  eq(b[0].y, y);
  assert.notDeepEqual(Buffer.from(key1), Buffer.from(key2));
  assert.throws(() => reconstruct([a[0]]), /threshold is 2/);
  assert.throws(() => reconstruct([]), /threshold is 2/);
  eq(reconstruct([a[1], a[2]]), key1);
  eq(reconstruct([b[1], b[2]]), key2);
});

test("a duplicate x is refused", () => {
  const shares = split(randomBytes(32), randomBytes(64));
  assert.throws(() => reconstruct([shares[0], { x: shares[0].x, y: shares[1].y }]), /duplicate x/);
});

test("a share whose y length is not 32 is refused", () => {
  const shares = split(randomBytes(32), randomBytes(64));
  assert.throws(() => reconstruct([shares[0], { x: 2, y: shares[1].y.slice(0, 31) }]), /y length is not 32/);
  assert.throws(() => reconstruct([shares[0], { x: 2, y: new Uint8Array(33) }]), /y length is not 32/);
});

test("a flipped share byte is refused", () => {
  const key = randomBytes(32);
  const shares = split(key, randomBytes(64));
  const flipped = shares.map((s) => ({ x: s.x, y: new Uint8Array(s.y) }));
  flipped[1].y[7] ^= 1;
  assert.throws(() => reconstruct(flipped), /flipped share byte/);
  eq(reconstruct([shares[0], shares[2]]), key);
  assert.notDeepEqual(Buffer.from(reconstruct([flipped[0], flipped[1]])), Buffer.from(key));
});
