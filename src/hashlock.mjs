// Audit-layer sha256 hashlock for a payment instruction.
//
// lock(preimage) stores the SHA-256 digest and drops the preimage. status stays
// "held" until the matching preimage is shown, then "released". A wrong preimage
// stays held. There is no timelock here.
//
// This is not an L2 condition. qledger already ran the payment.
// The chain still executed the transfer. The hashlock only records, for an
// auditor, whether the preimage has been shown.

import { createHash } from "node:crypto";

const sha256 = (bytes) => new Uint8Array(createHash("sha256").update(bytes).digest());

function requireDigest(digest) {
  if (!(digest instanceof Uint8Array) || digest.length !== 32) {
    throw new Error("digest must be 32 bytes");
  }
  return digest;
}

function requirePreimage(preimage) {
  if (!(preimage instanceof Uint8Array)) throw new Error("preimage must be bytes");
  return preimage;
}

/** @param {Uint8Array} preimage @returns {{ digest: Uint8Array }} */
export function lock(preimage) {
  return { digest: sha256(requirePreimage(preimage)) };
}

/**
 * @param {{ digest: Uint8Array, preimage?: Uint8Array|null }} args
 * @returns {"held"|"released"}
 */
export function status({ digest, preimage } = {}) {
  const want = requireDigest(digest);
  if (preimage == null) return "held";
  const got = sha256(requirePreimage(preimage));
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= got[i] ^ want[i];
  return diff === 0 ? "released" : "held";
}
