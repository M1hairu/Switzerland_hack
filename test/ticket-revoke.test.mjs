// #83: an auditor revokes a disclosure ticket by signing SHA-256(content key)
// with ML-DSA-44 under the domain bergwacht-ticket-revoke-v1.
// ticketRevoked is true only when one such signature verifies.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { revoke, ticketRevoked } from "../src/ticket-revoke.mjs";

const DOMAIN = "bergwacht-ticket-revoke-v1";
const context = new TextEncoder().encode(DOMAIN);
const sha256 = (b) => new Uint8Array(createHash("sha256").update(b).digest());

function auditor() {
  return ml_dsa44.keygen(randomBytes(32));
}

function revocation(contentKey, keys = auditor()) {
  return { keys, rev: revoke({ contentKey, secretKey: keys.secretKey, publicKey: keys.publicKey }) };
}

test("a valid auditor signature over the content-key hash revokes the ticket", () => {
  const contentKey = randomBytes(32);
  const { keys, rev } = revocation(contentKey);
  assert.deepEqual(rev.contentKeyHash, sha256(contentKey));
  assert.equal(rev.publicKey, keys.publicKey);
  assert.equal(ml_dsa44.verify(rev.signature, sha256(contentKey), keys.publicKey, { context }), true);
  assert.equal(ticketRevoked(contentKey, [rev]), true);
});

test("a flipped signature byte does not revoke", () => {
  const contentKey = randomBytes(32);
  const { rev } = revocation(contentKey);
  const signature = rev.signature.slice();
  signature[10] ^= 1;
  assert.equal(ticketRevoked(contentKey, [{ ...rev, signature }]), false);
});

test("a different key does not revoke", () => {
  const contentKey = randomBytes(32);
  const { keys, rev } = revocation(contentKey);
  const other = auditor();
  assert.equal(ticketRevoked(contentKey, [{ ...rev, publicKey: other.publicKey }]), false);
  const flippedKey = contentKey.slice();
  flippedKey[0] ^= 1;
  assert.equal(ticketRevoked(flippedKey, [rev]), false);
  const otherKey = randomBytes(32);
  const { rev: otherRev } = revocation(otherKey, keys);
  assert.equal(ticketRevoked(contentKey, [otherRev]), false);
});

test("ticketRevoked is true only if one revocation verifies", () => {
  const contentKey = randomBytes(32);
  const { rev } = revocation(contentKey);
  const signature = rev.signature.slice();
  signature[20] ^= 0xff;
  const bad = { ...rev, signature };
  const { rev: unrelated } = revocation(randomBytes(32));
  assert.equal(ticketRevoked(contentKey, []), false);
  assert.equal(ticketRevoked(contentKey, [bad, unrelated]), false);
  assert.equal(ticketRevoked(contentKey, [bad, rev]), true);
});

test("a signature that skips the hash or the domain does not revoke", () => {
  const contentKey = randomBytes(32);
  const keys = auditor();
  const hash = sha256(contentKey);
  const overRawKey = ml_dsa44.sign(contentKey, keys.secretKey, { context });
  const noDomain = ml_dsa44.sign(hash, keys.secretKey);
  const record = (signature) => ({ contentKeyHash: hash, publicKey: keys.publicKey, signature });
  assert.equal(ticketRevoked(contentKey, [record(overRawKey)]), false);
  assert.equal(ticketRevoked(contentKey, [record(noDomain)]), false);
});
