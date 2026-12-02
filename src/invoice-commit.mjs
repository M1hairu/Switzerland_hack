// Off-chain invoice commitment. The sealed instruction stores a 32-byte SHA-256
// digest; the file itself stays with the auditor and is checked later.

import { createHash } from "node:crypto";
import { bytesToHex } from "@qorechain/rdk";

const DIGEST_LEN = 32;

function requireDigest(digest) {
  if (!(digest instanceof Uint8Array) || digest.length !== DIGEST_LEN) {
    throw new Error("invoice digest must be 32 bytes");
  }
  return digest;
}

/** SHA-256 of the invoice file. Always 32 bytes. */
export function commit(bytes) {
  return new Uint8Array(createHash("sha256").update(bytes).digest());
}

/**
 * Copy `body` and set `invoiceSha256` to the hex digest.
 * The file bytes are not copied onto the instruction.
 * @param {object} body
 * @param {Uint8Array} digest  32-byte SHA-256 from {@link commit}
 */
export function bind(body, digest) {
  return { ...body, invoiceSha256: bytesToHex(requireDigest(digest)) };
}

/** True only when `bytes` are exactly the file that `body.invoiceSha256` commits to. */
export function verify(body, bytes) {
  const want = body?.invoiceSha256;
  if (typeof want !== "string" || want.length !== DIGEST_LEN * 2) return false;
  return bytesToHex(commit(bytes)) === want.toLowerCase();
}
