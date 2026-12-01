import test from "node:test";
import assert from "node:assert/strict";
import { plan } from "../src/netting.mjs";

/** Signed uqor delta per account. Gross transfers and the bilateral plan must match. */
function signedBalances(transfers) {
  const bal = new Map();
  const add = (id, delta) => bal.set(id, (bal.get(id) ?? 0n) + delta);
  for (const t of transfers) {
    add(t.from, -t.amountUqor);
    add(t.to, t.amountUqor);
  }
  return Object.fromEntries([...bal.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

test("opposite flows on one pair collapse to the absolute net in the larger direction", () => {
  const gross = [
    { from: "ana", to: "ben", amountUqor: 10n },
    { from: "ben", to: "ana", amountUqor: 4n },
  ];
  const netted = plan(gross);
  assert.deepEqual(netted, [{ from: "ana", to: "ben", amountUqor: 6n }]);
  assert.deepEqual(signedBalances(netted), signedBalances(gross));
});

test("the larger opposite flow sets the direction", () => {
  assert.deepEqual(plan([
    { from: "ana", to: "ben", amountUqor: 3n },
    { from: "ben", to: "ana", amountUqor: 10n },
  ]), [{ from: "ben", to: "ana", amountUqor: 7n }]);
});

test("a zero net emits nothing", () => {
  const gross = [
    { from: "ana", to: "ben", amountUqor: 5n },
    { from: "ben", to: "ana", amountUqor: 5n },
  ];
  assert.deepEqual(plan(gross), []);
  assert.deepEqual(signedBalances(plan(gross)), signedBalances(gross));
});

test("a zero-net pair is dropped and a third party stays gross", () => {
  const gross = [
    { from: "ana", to: "ben", amountUqor: 7n },
    { from: "ben", to: "ana", amountUqor: 7n },
    { from: "ana", to: "cara", amountUqor: 4n },
    { from: "ben", to: "cara", amountUqor: 2n },
    { from: "cara", to: "ben", amountUqor: 9n },
  ];
  const netted = plan(gross);
  assert.deepEqual(netted, [
    { from: "ana", to: "cara", amountUqor: 4n },
    { from: "cara", to: "ben", amountUqor: 7n },
  ]);
  assert.deepEqual(signedBalances(netted), signedBalances(gross));
});

test("several transfers in one direction sum before the net", () => {
  assert.deepEqual(plan([
    { from: "ana", to: "ben", amountUqor: 2n },
    { from: "ana", to: "ben", amountUqor: 3n },
    { from: "ben", to: "ana", amountUqor: 1n },
  ]), [{ from: "ana", to: "ben", amountUqor: 4n }]);
});

test("a three-cycle stays three gross legs — bilateral, not a global clear", () => {
  const gross = [
    { from: "cara", to: "ana", amountUqor: 5n },
    { from: "ana", to: "ben", amountUqor: 5n },
    { from: "ben", to: "cara", amountUqor: 5n },
  ];
  assert.deepEqual(plan(gross), [
    { from: "ana", to: "ben", amountUqor: 5n },
    { from: "ben", to: "cara", amountUqor: 5n },
    { from: "cara", to: "ana", amountUqor: 5n },
  ]);
  assert.deepEqual(signedBalances(plan(gross)), { ana: 0n, ben: 0n, cara: 0n });
});

test("a self-transfer throws", () => {
  assert.throws(() => plan([{ from: "ana", to: "ana", amountUqor: 1n }]), /self-transfer/);
});

test("a self-transfer among real payments throws", () => {
  assert.throws(() => plan([
    { from: "ana", to: "ben", amountUqor: 8n },
    { from: "ben", to: "ben", amountUqor: 1n },
  ]), /self-transfer/);
});

test("amounts above 2^53 stay exact bigints and still conserve", () => {
  const big = (1n << 80n) + 5n;
  const gross = [
    { from: "ana", to: "ben", amountUqor: big },
    { from: "ben", to: "ana", amountUqor: 5n },
  ];
  const netted = plan(gross);
  assert.deepEqual(netted, [{ from: "ana", to: "ben", amountUqor: 1n << 80n }]);
  assert.equal(typeof netted[0].amountUqor, "bigint");
  assert.deepEqual(signedBalances(netted), signedBalances(gross));
});

// Numerical Recipes LCG. Seed is fixed so the 30 transfers never drift.
function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s;
  };
}

test("fixed-seed random transfers: gross and plan leave the same signed balance map", () => {
  const rnd = lcg(92);
  const ids = ["ana", "ben", "cara", "dan"];
  const gross = [];
  for (let i = 0; i < 30; i++) {
    const from = ids[rnd() % ids.length];
    let to = ids[rnd() % ids.length];
    if (to === from) to = ids[(ids.indexOf(from) + 1) % ids.length];
    gross.push({ from, to, amountUqor: BigInt((rnd() % 1000) + 1) });
  }
  assert.equal(gross.length, 30);
  const netted = plan(gross);
  assert.deepEqual(signedBalances(netted), signedBalances(gross));
  const seen = new Set();
  for (const t of netted) {
    assert.notEqual(t.from, t.to);
    assert.equal(t.amountUqor > 0n, true);
    const key = [t.from, t.to].sort().join("\0");
    assert.equal(seen.has(key), false, "one transfer per unordered pair");
    seen.add(key);
  }
});
