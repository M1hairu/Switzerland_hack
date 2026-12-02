// Revoke a disclosure ticket: an auditor signs SHA-256 of the 32-byte content key
// with ML-DSA-44. The domain bergwacht-ticket-revoke-v1 is the signature context.
// ticketRevoked is true only when one revocation in the caller's list verifies
// against the auditor public key the caller passes in.

import { createHash } from "node:crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";

const DOMAIN = "bergwacht-ticket-revoke-v1";
const context = new TextEncoder().encode(DOMAIN);

const sha256 = (b) => new Uint8Array(createHash("sha256").update(b).digest());

function contentKeyBytes(contentKey) {
  if (!(contentKey instanceof Uint8Array) || contentKey.length !== 32) {
    throw new Error("content key must be 32 bytes");
  }
  return contentKey;
}

/**
 * @param {{ contentKey: Uint8Array, secretKey: Uint8Array, publicKey: Uint8Array }} args
 * @returns {{ contentKeyHash: Uint8Array, publicKey: Uint8Array, signature: Uint8Array }}
 */
export function revoke({ contentKey, secretKey, publicKey }) {
  const contentKeyHash = sha256(contentKeyBytes(contentKey));
  const signature = ml_dsa44.sign(contentKeyHash, secretKey, { context });
  return { contentKeyHash, publicKey, signature };
}

/**
 * True only if one revocation in the list is signed by `auditorPublicKey` for this content key.
 * The public key carried inside a revocation is never trusted on its own.
 */
export function ticketRevoked(contentKey, revocations, auditorPublicKey) {
  if (!Array.isArray(revocations) || !(auditorPublicKey instanceof Uint8Array)) return false;
  const hash = sha256(contentKeyBytes(contentKey));
  for (const r of revocations) {
    if (!r || !(r.signature instanceof Uint8Array) || !(r.publicKey instanceof Uint8Array)) continue;
    if (Buffer.compare(Buffer.from(r.publicKey), Buffer.from(auditorPublicKey)) !== 0) continue;
    try {
      if (ml_dsa44.verify(r.signature, hash, auditorPublicKey, { context })) return true;
    } catch {
      // a malformed signature or key does not revoke
    }
  }
  return false;
}
