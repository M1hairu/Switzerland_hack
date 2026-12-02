// #69: truncated and bit-flipped sealed posts must not yield a plaintext.
// The BWSI tx-hash prefix is outside the envelope AEAD, so a flipped hash still
// decrypts. Returning that body is a failure. An honest post must still open.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  qledgerKeypairFromSeed, kemKeypairFromSeed, signQledgerTx, encodeQledgerTx,
} from "@qorechain/rdk";
import { sealInstruction, parseInstructionPost, openInstruction, MAGIC } from "../src/sealed.mjs";

const chainId = "qorechain-diana";
const rollupId = "bergwacht-test";
const ana = qledgerKeypairFromSeed(randomBytes(32));
const ben = qledgerKeypairFromSeed(randomBytes(32));
const people = Object.fromEntries(["ana", "ben", "auditor"].map((n) => {
  const k = kemKeypairFromSeed(randomBytes(64));
  return [n, { member: `qor1${n}placeholder`, ...k }];
}));
const recipients = ["ana", "ben", "auditor"].map((n) => ({ member: people[n].member, encapsulationKey: people[n].publicKey }));
const txBytes = encodeQledgerTx(signQledgerTx({ chainId, rollupId, ...ana, nonce: 0, to: ben.accountId, amount: 500_000 }));
const body = { ref: "INV-2026-0042", memo: "Cheese wheels, 12 × Gruyère AOP, net 30", payeeName: "Ben's Fromagerie GmbH" };
const post = sealInstruction({ chainId, rollupId, txBytes, body, recipients });

const openAsBen = (buf, withTx) => openInstruction({
  chainId, rollupId, post: buf, member: people.ben.member, decapsulationKey: people.ben.secretKey,
  ...(withTx ? { txBytes } : {}),
});

/** A throw is success. A returned plaintext is failure. Both open paths: with the L2 tx and without. */
function assertNoPlaintext(buf, label) {
  for (const withTx of [true, false]) {
    let opened;
    try {
      opened = openAsBen(buf, withTx);
    } catch {
      continue;
    }
    assert.equal(
      opened.body, undefined,
      `${label}${withTx ? "" : " (no txBytes)"}: returned plaintext ${JSON.stringify(opened.body)}`,
    );
  }
}

/** xorshift32 (Marsaglia). Seed is fixed so the 100 buffers do not change between runs. */
function xorshift32(seed) {
  let x = seed >>> 0;
  return () => {
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    return x >>> 0;
  };
}

test("an honest sealed post still parses and opens", () => {
  const parsed = parseInstructionPost(post);
  assert.ok(parsed, "parseInstructionPost dropped an honest post");
  assert.equal(parsed.signed, false);
  assert.equal(parsed.members.length, recipients.length);
  const opened = openAsBen(post, true);
  assert.equal(opened.body.ref, body.ref);
  assert.equal(opened.body.memo, body.memo);
  assert.equal(opened.valid, true);
  assert.equal(openAsBen(post, false).body.ref, body.ref);
});

test("twenty chosen bit-flips of a sealed post return no plaintext", () => {
  const env = MAGIC.length + 33;
  // Eight of these sit in the tx-hash prefix (bytes 5..36), which is not AEAD-bound.
  const offsets = [
    0, 2, 4,
    5, 6, 9, 13, 17, 21, 28, 36,
    env, env + 4, env + 12, env + 40,
    env + 256,
    env + 1600,
    env + 3200,
    post.length - 2,
    post.length - 1,
  ];
  assert.equal(offsets.length, 20);
  for (const i of offsets) {
    assert.ok(i >= 0 && i < post.length, `offset ${i} outside post of ${post.length}`);
    const flipped = post.slice();
    flipped[i] ^= 1;
    assertNoPlaintext(flipped, `byte ${i} flipped`);
  }
});

test("every truncated prefix of a sealed post returns no plaintext", () => {
  for (let n = 0; n < post.length; n++) assertNoPlaintext(post.slice(0, n), `prefix ${n}`);
});

test("100 xorshift buffers of length 0..64 return no plaintext", () => {
  const next = xorshift32(0xC0FFEE);
  for (let n = 0; n < 100; n++) {
    const len = n % 65;
    const buf = new Uint8Array(len);
    for (let i = 0; i < len; i++) buf[i] = next() & 0xff;
    assertNoPlaintext(buf, `xorshift[${n}] len ${len}`);
  }
});
