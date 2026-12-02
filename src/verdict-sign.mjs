// A watchtower verdict file, checked against the watchtower's expected ML-DSA-44 key.
// The key inside the file is never trusted on its own.
//
// Signed message: SHA-256( UTF-8( "bergwacht-verdict-v1" || canonical JSON ) )
// of exactly { rollupId, batchIndex, height, stateRoot, ok }.
// Canonical JSON matches src/sealed.mjs canonical: sorted keys, no whitespace.

import { createHash } from "node:crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { bytesToHex, hexToBytes } from "@qorechain/rdk";
import { canonical } from "./sealed.mjs";

export const DOMAIN = "bergwacht-verdict-v1";

const FIELDS = ["rollupId", "batchIndex", "height", "stateRoot", "ok"];
const enc = new TextEncoder();

function shapeError(verdict) {
  if (!verdict || typeof verdict !== "object" || Array.isArray(verdict)) return "verdict must be an object";
  for (const k of Object.keys(verdict)) {
    if (!FIELDS.includes(k)) return "extra field";
  }
  for (const k of FIELDS) {
    if (!Object.hasOwn(verdict, k)) return "missing field";
  }
  if (typeof verdict.rollupId !== "string") return "rollupId must be a string";
  if (!Number.isSafeInteger(verdict.batchIndex) || verdict.batchIndex < 0) return "batchIndex must be a non-negative integer";
  if (!Number.isSafeInteger(verdict.height) || verdict.height < 0) return "height must be a non-negative integer";
  if (typeof verdict.stateRoot !== "string" || !/^[0-9a-fA-F]{64}$/.test(verdict.stateRoot)) return "stateRoot must be 64 hex chars";
  if (typeof verdict.ok !== "boolean") return "ok must be a boolean";
  return null;
}

/** SHA-256 of the domain concatenated with the canonical verdict JSON. */
export function verdictMessage(verdict) {
  return new Uint8Array(createHash("sha256").update(enc.encode(DOMAIN + canonical(verdict))).digest());
}

/**
 * Sign a verdict. `signer` is an ML-DSA-44 key pair (`publicKey`, `secretKey`).
 * @returns {{ verdict: object, publicKey: string, signature: string }}
 */
export function signVerdict(verdict, signer) {
  const err = shapeError(verdict);
  if (err) throw new Error(err);
  if (!signer?.secretKey || !signer?.publicKey) throw new Error("signer key");
  const body = {
    rollupId: verdict.rollupId,
    batchIndex: verdict.batchIndex,
    height: verdict.height,
    stateRoot: verdict.stateRoot,
    ok: verdict.ok,
  };
  const signature = ml_dsa44.sign(verdictMessage(body), signer.secretKey);
  return { verdict: body, publicKey: bytesToHex(signer.publicKey), signature: bytesToHex(signature) };
}

/**
 * Check a verdict file against the expected signer key. Never throws.
 * @param {object} file
 * @param {Uint8Array} expectedPublicKey  ML-DSA-44 public key of the watchtower the caller trusts
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function verifyVerdict(file, expectedPublicKey) {
  if (!file || typeof file !== "object" || Array.isArray(file)) return { ok: false, reason: "bad file" };
  if (typeof file.publicKey !== "string" || typeof file.signature !== "string") return { ok: false, reason: "bad file" };
  if (!file.verdict || typeof file.verdict !== "object" || Array.isArray(file.verdict)) return { ok: false, reason: "bad file" };
  const err = shapeError(file.verdict);
  if (err) return { ok: false, reason: err };
  let expectedHex = "";
  try {
    expectedHex = bytesToHex(expectedPublicKey);
  } catch {
    expectedHex = "";
  }
  if (!expectedHex || file.publicKey.toLowerCase() !== expectedHex) return { ok: false, reason: "unexpected key" };
  let good = false;
  try {
    const pk = hexToBytes(file.publicKey);
    const sig = hexToBytes(file.signature);
    good = ml_dsa44.verify(sig, verdictMessage(file.verdict), pk) === true;
  } catch {
    good = false;
  }
  return good ? { ok: true } : { ok: false, reason: "bad signature" };
}
