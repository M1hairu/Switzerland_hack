// L2 account key rotation.
//
// The current ML-DSA-44 key signs the SHA-256 of
// bergwacht-l2-rotate-v1|chainId|rollupId|accountId|newPublicKeyHex|height.
// apply installs the new public key and rotationHeight only when that signature
// verifies and the height is strictly above account.rotationHeight.
// Replay does not consume this post yet.

import { createHash } from "node:crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { bytesToHex, hexToBytes } from "@qorechain/rdk";

export const ROTATION_DOMAIN = "bergwacht-l2-rotate-v1";
const enc = new TextEncoder();

const sha256 = (bytes) => new Uint8Array(createHash("sha256").update(bytes).digest());

function canonicalId(id) {
  return String(id).replace(/^0x/, "").toLowerCase();
}

function canonicalKeyHex(key) {
  const hex = typeof key === "string" ? key.replace(/^0x/, "") : bytesToHex(key);
  return hex.toLowerCase();
}

const ML_DSA_44_PUBLIC_KEY_HEX = /^[0-9a-f]{2624}$/;

/** Refuse anything but a 1312-byte ML-DSA-44 public key: a malformed key would lock the account. */
function checkedKeyHex(key) {
  const hex = canonicalKeyHex(key ?? "");
  if (!ML_DSA_44_PUBLIC_KEY_HEX.test(hex)) throw new Error("new public key refused: not a 1312-byte ML-DSA-44 public key");
  return hex;
}

function heightDecimal(height) {
  return BigInt(height);
}

/** SHA-256 of the domain-separated rotation preimage. */
export function rotationMessage({ chainId, rollupId, accountId, newPublicKeyHex, height }) {
  const h = heightDecimal(height).toString();
  const preimage = `${ROTATION_DOMAIN}|${chainId}|${rollupId}|${canonicalId(accountId)}|${canonicalKeyHex(newPublicKeyHex)}|${h}`;
  return sha256(enc.encode(preimage));
}

/**
 * Sign a rotation with the current account key.
 * @param {object} p
 * @param {string} p.chainId
 * @param {string} p.rollupId
 * @param {string} p.accountId
 * @param {Uint8Array|string} p.newPublicKey
 * @param {number|bigint|string} p.height
 * @param {Uint8Array} p.secretKey  ML-DSA-44 secret key of the current public key
 */
export function signRotation({ chainId, rollupId, accountId, newPublicKey, height, secretKey }) {
  const newPublicKeyHex = checkedKeyHex(newPublicKey);
  const id = canonicalId(accountId);
  const h = heightDecimal(height).toString();
  const signature = ml_dsa44.sign(
    rotationMessage({ chainId, rollupId, accountId: id, newPublicKeyHex, height: h }),
    secretKey,
  );
  return { chainId, rollupId, accountId: id, newPublicKeyHex, height: h, signature };
}

/** True only when `account.publicKey` (the current key) signed this rotation for this account. */
export function verifyRotation(account, rotation) {
  try {
    const message = rotationMessage({
      chainId: account.chainId,
      rollupId: account.rollupId,
      accountId: account.accountId,
      newPublicKeyHex: rotation.newPublicKeyHex,
      height: rotation.height,
    });
    return ml_dsa44.verify(rotation.signature, message, account.publicKey) === true;
  } catch {
    return false;
  }
}

/**
 * Install the new public key. Refuses a signature the current key did not make,
 * and refuses height <= account.rotationHeight (replay of an old rotation).
 * @param {{chainId: string, rollupId: string, accountId: string, publicKey: Uint8Array, rotationHeight: number|bigint|string}} account
 * @param {{newPublicKeyHex: string, height: number|bigint|string, signature: Uint8Array}} rotation
 */
export function apply(account, rotation) {
  const newKeyHex = checkedKeyHex(rotation.newPublicKeyHex);
  const height = heightDecimal(rotation.height);
  const current = heightDecimal(account.rotationHeight);
  if (height <= current) throw new Error("rotation height refused");
  if (!verifyRotation(account, rotation)) throw new Error("rotation signature refused");
  return {
    ...account,
    publicKey: hexToBytes(newKeyHex),
    rotationHeight: Number(height),
  };
}
