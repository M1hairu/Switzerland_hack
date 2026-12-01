import { test } from "node:test";
import assert from "node:assert/strict";
import { expiryStatus } from "../src/expiry.mjs";

test("a missing notAfter is none, never expired", () => {
  assert.equal(expiryStatus({ height: 100n }), "none");
  assert.equal(expiryStatus({ notAfter: undefined, height: 1n }), "none");
  assert.equal(expiryStatus({ notAfter: null, height: 1n }), "none");
});

test("height equal to notAfter is still valid, including zero", () => {
  assert.equal(expiryStatus({ notAfter: 50n, height: 50n }), "valid");
  assert.equal(expiryStatus({ notAfter: 0n, height: 0n }), "valid");
});

test("a height before notAfter is valid", () => {
  assert.equal(expiryStatus({ notAfter: 50n, height: 0n }), "valid");
  assert.equal(expiryStatus({ notAfter: 50n, height: 49n }), "valid");
});

test("height notAfter+1 is expired, and later heights stay expired", () => {
  assert.equal(expiryStatus({ notAfter: 50n, height: 51n }), "expired");
  assert.equal(expiryStatus({ notAfter: 0n, height: 1n }), "expired");
  assert.equal(expiryStatus({ notAfter: 50n, height: 1000n }), "expired");
});

test("a negative notAfter throws", () => {
  assert.throws(() => expiryStatus({ notAfter: -1n, height: 0n }), /notAfter/);
  assert.throws(() => expiryStatus({ notAfter: -100n, height: -100n }), /notAfter/);
});

test("heights are bigint, including past Number.MAX_SAFE_INTEGER", () => {
  assert.throws(() => expiryStatus({ notAfter: 10, height: 10n }), /bigint/);
  assert.throws(() => expiryStatus({ notAfter: 10n, height: 10 }), /bigint/);
  assert.throws(() => expiryStatus({ notAfter: "50", height: 50n }), /bigint/);
  const h = 2n ** 53n;
  assert.equal(expiryStatus({ notAfter: h, height: h }), "valid");
  assert.equal(expiryStatus({ notAfter: h, height: h + 1n }), "expired");
});
