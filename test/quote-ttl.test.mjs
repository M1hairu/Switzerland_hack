import { test } from "node:test";
import assert from "node:assert/strict";
import { quoteFresh } from "../src/quote-ttl.mjs";

test("quote is live one block before quotedAt + ttl and expired at the deadline", () => {
  const quotedAt = 100n;
  const ttlBlocks = 10n;
  assert.equal(quoteFresh({ quotedAt, nowHeight: quotedAt + ttlBlocks - 1n, ttlBlocks }), true);
  assert.equal(quoteFresh({ quotedAt, nowHeight: quotedAt + ttlBlocks, ttlBlocks }), false);
});

test("quote stays live at the quoted height and one block later when ttl allows it", () => {
  const quotedAt = 50n;
  const ttlBlocks = 8n;
  assert.equal(quoteFresh({ quotedAt, nowHeight: quotedAt, ttlBlocks }), true);
  assert.equal(quoteFresh({ quotedAt, nowHeight: quotedAt + 1n, ttlBlocks }), true);
});

test("a longer ttl keeps a height live that the shorter ttl has already expired", () => {
  const quotedAt = 10n;
  const nowHeight = 15n;
  assert.equal(quoteFresh({ quotedAt, nowHeight, ttlBlocks: 5n }), false);
  assert.equal(quoteFresh({ quotedAt, nowHeight, ttlBlocks: 6n }), true);
});

test("quote is expired after the deadline", () => {
  const quotedAt = 100n;
  const ttlBlocks = 10n;
  assert.equal(quoteFresh({ quotedAt, nowHeight: quotedAt + ttlBlocks + 5n, ttlBlocks }), false);
});

test("ttlBlocks of zero throws", () => {
  assert.throws(
    () => quoteFresh({ quotedAt: 1n, nowHeight: 1n, ttlBlocks: 0n }),
    /ttlBlocks/,
  );
});

test("negative ttlBlocks throws", () => {
  assert.throws(
    () => quoteFresh({ quotedAt: 1n, nowHeight: 1n, ttlBlocks: -3n }),
    /ttlBlocks/,
  );
});

test("quotedAt, nowHeight and ttlBlocks must be bigint", () => {
  assert.throws(
    () => quoteFresh({ quotedAt: 1, nowHeight: 1, ttlBlocks: 5 }),
    /bigint/,
  );
});
