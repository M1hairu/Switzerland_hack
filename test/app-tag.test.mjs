import { test } from "node:test";
import assert from "node:assert/strict";
import {
  encodeQledgerDeposit, QLEDGER_DEPOSIT_POSTER_PREFIX, qledgerKeypairFromSeed, signQledgerTx, encodeQledgerTx,
} from "@qorechain/rdk";
import { randomBytes } from "node:crypto";
import { MAGIC } from "../src/sealed.mjs";
import { LINK_MAGIC } from "../src/replay.mjs";
import { classify } from "../src/app-tag.mjs";

const enc = new TextEncoder();

function cat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function startsWith(payload, magic) {
  return payload.length >= magic.length && magic.every((b, i) => payload[i] === b);
}

test("a payload that starts with the sealed magic BWSI is bergwacht", () => {
  const payload = cat(MAGIC, Uint8Array.of(1), enc.encode("sealed-rest"));
  assert.equal(classify(payload, "qor1payer"), "bergwacht");
});

test("the sealed magic alone is bergwacht", () => {
  assert.equal(classify(MAGIC, "qor1payer"), "bergwacht");
});

test("a payload that starts with the link magic BWLK is bergwacht", () => {
  const payload = cat(LINK_MAGIC, Uint8Array.of(1), enc.encode("link-body"));
  assert.equal(classify(payload, "qor1wallet"), "bergwacht");
});

test("a deposit poster is bergwacht even when the payload has no app magic", () => {
  const payload = encodeQledgerDeposit(new Uint8Array(32).fill(7), 1_000_000n);
  assert.equal(startsWith(payload, MAGIC), false);
  assert.equal(startsWith(payload, LINK_MAGIC), false);
  assert.equal(classify(payload, `${QLEDGER_DEPOSIT_POSTER_PREFIX}qor1depositor`), "bergwacht");
});

test("a deposit stays bergwacht when ASCII BWSI sits in the middle of its payload", () => {
  const payload = cat(enc.encode("QL"), MAGIC, enc.encode("padded"));
  assert.equal(classify(payload, `${QLEDGER_DEPOSIT_POSTER_PREFIX}qor1depositor`), "bergwacht");
});

test("ASCII BWSI in the middle of a payload is foreign", () => {
  const payload = cat(enc.encode("other-app "), MAGIC, enc.encode(" trailing"));
  assert.equal(startsWith(payload, MAGIC), false);
  assert.equal(classify(payload, "qor1stranger"), "foreign");
});

test("ASCII BWLK in the middle of a payload is foreign", () => {
  const payload = cat(enc.encode("xx"), LINK_MAGIC, enc.encode("yy"));
  assert.equal(classify(payload, "qor1stranger"), "foreign");
});

test("a post with neither magic nor a deposit poster is foreign", () => {
  assert.equal(classify(enc.encode("hello from another rollup app"), "qor1other"), "foreign");
});

test("lowercase bwsi at the start is not the sealed magic", () => {
  assert.equal(classify(enc.encode("bwsi-not-the-tag"), "qor1other"), "foreign");
});

test("a truncated BWSI prefix is foreign", () => {
  assert.equal(classify(MAGIC.slice(0, 3), "qor1other"), "foreign");
});

test("BWSI with the first byte changed is foreign", () => {
  const payload = new Uint8Array(MAGIC);
  payload[0] ^= 0xff;
  assert.equal(classify(payload, "qor1other"), "foreign");
});

test("a poster that merely contains the deposit prefix is foreign", () => {
  assert.equal(classify(enc.encode("nope"), `not-${QLEDGER_DEPOSIT_POSTER_PREFIX}qor1x`), "foreign");
});

test("an empty payload from a normal poster is foreign", () => {
  assert.equal(classify(new Uint8Array(), "qor1other"), "foreign");
});

test("a signed bare qledger transfer (our payment, no BWSI prefix) is bergwacht", () => {
  const ana = qledgerKeypairFromSeed(randomBytes(32));
  const ben = qledgerKeypairFromSeed(randomBytes(32));
  const tx = encodeQledgerTx(signQledgerTx({
    chainId: "qorechain-diana", rollupId: "bergwacht-test", ...ana, nonce: 0, to: ben.accountId, amount: 1000,
  }));
  assert.equal(classify(tx, "qor1ana"), "bergwacht");
});
