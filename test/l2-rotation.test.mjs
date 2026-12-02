// #95: an L2 account names a new ML-DSA-44 key only with a signature by the current one.
// A rotation at a height at or below the account's current rotation height is refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { qledgerKeypairFromSeed, bytesToHex } from "@qorechain/rdk";
import { apply, signRotation, verifyRotation, rotationMessage } from "../src/l2-rotation.mjs";

const chainId = "qorechain-diana";
const rollupId = "bergwacht-test";
const old = qledgerKeypairFromSeed(randomBytes(32));
const accountId = bytesToHex(old.accountId);

function account(rotationHeight = 0) {
  return { chainId, rollupId, accountId, publicKey: old.publicKey, rotationHeight };
}

function sign(fields) {
  return signRotation({ chainId, rollupId, accountId, secretKey: old.secretKey, ...fields });
}

const sha256 = (text) => new Uint8Array(createHash("sha256").update(text).digest());

test("the signed message is sha256 of bergwacht-l2-rotate-v1|chain|rollup|account|newKey|height", () => {
  const next = qledgerKeypairFromSeed(randomBytes(32));
  const newPublicKeyHex = bytesToHex(next.publicKey);
  const height = 10;
  const preimage = `bergwacht-l2-rotate-v1|${chainId}|${rollupId}|${accountId}|${newPublicKeyHex}|${height}`;
  const digest = sha256(preimage);
  assert.deepEqual(rotationMessage({ chainId, rollupId, accountId, newPublicKeyHex, height }), digest);
  const rotation = sign({ newPublicKey: next.publicKey, height });
  assert.equal(ml_dsa44.verify(rotation.signature, digest, old.publicKey), true);
});

test("the current key verifies and apply installs the new key at that height", () => {
  const next = qledgerKeypairFromSeed(randomBytes(32));
  const rotation = sign({ newPublicKey: next.publicKey, height: 10 });
  const before = account(0);
  assert.equal(verifyRotation(before, rotation), true);
  const updated = apply(before, rotation);
  assert.equal(bytesToHex(updated.publicKey), bytesToHex(next.publicKey));
  assert.equal(updated.rotationHeight, 10);
  assert.equal(updated.accountId, accountId);
  assert.equal(before.rotationHeight, 0);
  assert.equal(bytesToHex(before.publicKey), bytesToHex(old.publicKey));
  assert.throws(() => apply(updated, rotation), /height/);
});

test("a different key does not verify and apply refuses it", () => {
  const eve = qledgerKeypairFromSeed(randomBytes(32));
  const next = qledgerKeypairFromSeed(randomBytes(32));
  const rotation = signRotation({
    chainId, rollupId, accountId, newPublicKey: next.publicKey, height: 10, secretKey: eve.secretKey,
  });
  assert.equal(verifyRotation(account(), rotation), false);
  assert.throws(() => apply(account(), rotation), /signature/);
});

test("a rotation at a height equal to or below the current rotation height is refused", () => {
  const next = qledgerKeypairFromSeed(randomBytes(32));
  const current = account(20);
  const same = sign({ newPublicKey: next.publicKey, height: 20 });
  const below = sign({ newPublicKey: next.publicKey, height: 19 });
  assert.equal(verifyRotation(current, same), true);
  assert.throws(() => apply(current, same), /height/);
  assert.throws(() => apply(current, below), /height/);
  const above = sign({ newPublicKey: next.publicKey, height: 21 });
  const updated = apply(current, above);
  assert.equal(updated.rotationHeight, 21);
  assert.equal(bytesToHex(updated.publicKey), bytesToHex(next.publicKey));
});

test("the signature is bound to chain, rollup, account, new key and height", () => {
  const next = qledgerKeypairFromSeed(randomBytes(32));
  const eve = qledgerKeypairFromSeed(randomBytes(32));
  const rotation = sign({ newPublicKey: next.publicKey, height: 8 });
  const otherChain = signRotation({
    chainId: "other-chain", rollupId, accountId, newPublicKey: next.publicKey, height: 8, secretKey: old.secretKey,
  });
  const otherRollup = signRotation({
    chainId, rollupId: "other-rollup", accountId, newPublicKey: next.publicKey, height: 8, secretKey: old.secretKey,
  });
  const otherAccount = signRotation({
    chainId, rollupId, accountId: bytesToHex(eve.accountId), newPublicKey: next.publicKey, height: 8, secretKey: old.secretKey,
  });
  assert.equal(verifyRotation(account(), otherChain), false);
  assert.equal(verifyRotation(account(), otherRollup), false);
  assert.equal(verifyRotation(account(), otherAccount), false);
  assert.equal(verifyRotation(account(), { ...rotation, height: 9 }), false);
  assert.equal(verifyRotation(account(), { ...rotation, newPublicKeyHex: bytesToHex(eve.publicKey) }), false);
  const flipped = Uint8Array.from(rotation.signature);
  flipped[0] ^= 0xff;
  assert.equal(verifyRotation(account(), { ...rotation, signature: flipped }), false);
});

test("after rotation only the new key can name the next one", () => {
  const next = qledgerKeypairFromSeed(randomBytes(32));
  const third = qledgerKeypairFromSeed(randomBytes(32));
  const updated = apply(account(0), sign({ newPublicKey: next.publicKey, height: 10 }));
  const byOld = sign({ newPublicKey: third.publicKey, height: 11 });
  assert.equal(verifyRotation(updated, byOld), false);
  assert.throws(() => apply(updated, byOld), /signature/);
  const byNew = signRotation({
    chainId, rollupId, accountId, newPublicKey: third.publicKey, height: 11, secretKey: next.secretKey,
  });
  const again = apply(updated, byNew);
  assert.equal(bytesToHex(again.publicKey), bytesToHex(third.publicKey));
  assert.equal(again.rotationHeight, 11);
});

test("a new key that is not a 1312-byte ML-DSA-44 public key is refused (review FIX)", () => {
  const short = randomBytes(32);
  assert.throws(() => sign({ newPublicKey: short, height: 10 }), /public key/);
  const next = qledgerKeypairFromSeed(randomBytes(32));
  const good = sign({ newPublicKey: next.publicKey, height: 10 });
  const forged = { ...good, newPublicKeyHex: bytesToHex(short) };
  forged.signature = ml_dsa44.sign(
    rotationMessage({ chainId, rollupId, accountId, newPublicKeyHex: forged.newPublicKeyHex, height: 10 }),
    old.secretKey,
  );
  assert.throws(() => apply(account(), forged), /public key/);
  assert.throws(() => apply(account(), { ...good, newPublicKeyHex: "" }), /public key/);
  assert.throws(() => apply(account(), { ...good, newPublicKeyHex: bytesToHex(next.publicKey).slice(1) }), /public key/);
});
