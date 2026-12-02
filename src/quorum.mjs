// Quorum of signed watchtower verdicts for one batch.
//
// A challenge must not go out while two trusted watchtowers disagree on the state
// root of this batch. A verdict counts only when its key is in trustedKeys and it
// names the expected rollupId and batchIndex. Signatures are checked in this file. verdict-sign.mjs is a separate
// issue and is not imported; the signed bytes match that issue.
//
// SHA-256 of UTF-8 "bergwacht-verdict-v1" concatenated with the canonical JSON
// of exactly { rollupId, batchIndex, height, stateRoot, ok } (sorted keys, no
// whitespace, the same rules as src/sealed.mjs canonical). ML-DSA-44 signs that
// 32-byte digest. A file is { verdict, publicKey, signature }.

import { createHash } from "node:crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { bytesToHex, hexToBytes } from "@qorechain/rdk";
import { canonical } from "./sealed.mjs";

const enc = new TextEncoder();
export const VERDICT_DOMAIN = "bergwacht-verdict-v1";
const FIELDS = ["rollupId", "batchIndex", "height", "stateRoot", "ok"];
const PK_LEN = ml_dsa44.lengths.publicKey;
const SIG_LEN = ml_dsa44.lengths.signature;
const ROOT_HEX = /^[0-9a-fA-F]{64}$/;

function shapeError(verdict) {
  if (!verdict || typeof verdict !== "object" || Array.isArray(verdict)) return "bad file";
  for (const key of Object.keys(verdict)) {
    if (!FIELDS.includes(key)) return "extra field";
  }
  for (const key of FIELDS) {
    if (!Object.hasOwn(verdict, key)) return "missing field";
  }
  if (typeof verdict.rollupId !== "string") return "rollupId";
  if (!Number.isSafeInteger(verdict.batchIndex) || verdict.batchIndex < 0) return "batchIndex";
  if (!Number.isSafeInteger(verdict.height) || verdict.height < 0) return "height";
  if (typeof verdict.stateRoot !== "string" || !ROOT_HEX.test(verdict.stateRoot)) return "stateRoot";
  if (typeof verdict.ok !== "boolean") return "ok";
  return null;
}

/** 32-byte message ML-DSA-44 signs. The domain is concatenated with the canonical JSON. */
export function verdictDigest(verdict) {
  const err = shapeError(verdict);
  if (err) throw new TypeError(err);
  const body = {
    rollupId: verdict.rollupId,
    batchIndex: verdict.batchIndex,
    height: verdict.height,
    stateRoot: verdict.stateRoot,
    ok: verdict.ok,
  };
  return createHash("sha256").update(enc.encode(VERDICT_DOMAIN + canonical(body))).digest();
}

/**
 * @param {object} file  { verdict, publicKey, signature }
 * @returns {{ ok: true, stateRoot: string } | { ok: false, reason: string }}
 */
export function verifyVerdict(file) {
  if (!file || typeof file !== "object" || Array.isArray(file)) return { ok: false, reason: "bad file" };
  if (typeof file.publicKey !== "string" || typeof file.signature !== "string") return { ok: false, reason: "bad file" };
  const err = shapeError(file.verdict);
  if (err) return { ok: false, reason: err };
  try {
    const publicKey = hexToBytes(file.publicKey);
    const signature = hexToBytes(file.signature);
    if (publicKey.length !== PK_LEN || signature.length !== SIG_LEN) return { ok: false, reason: "bad signature" };
    if (ml_dsa44.verify(signature, verdictDigest(file.verdict), publicKey) !== true) {
      return { ok: false, reason: "bad signature" };
    }
  } catch {
    return { ok: false, reason: "bad signature" };
  }
  return { ok: true, stateRoot: file.verdict.stateRoot.toLowerCase() };
}

/** @param {Set<string>} roots lowercase state roots of the valid signatures */
function decide(roots) {
  if (roots.size < 1) return "none";
  if (roots.size === 1) return "agree";
  return "hold";
}

/**
 * @param {object[]} verdicts  verdict files
 * @param {{ rollupId: string, batchIndex: number, trustedKeys: (string|Uint8Array)[] }} expected
 *   only verdicts for this rollup and batch, signed by one of these ML-DSA-44 keys, count
 * @returns {"agree" | "hold" | "none"}
 *   agree — at least one counted signature, and every counted one names the same root
 *   hold  — two or more counted signatures name different roots
 *   none  — nothing counts (an invalid signature, an untrusted key or another batch does not)
 */
export function quorum(verdicts, { rollupId, batchIndex, trustedKeys } = {}) {
  const roots = new Set();
  if (!Array.isArray(verdicts) || !Array.isArray(trustedKeys)) return "none";
  const trusted = new Set(trustedKeys.map((k) => (typeof k === "string" ? k : bytesToHex(k)).toLowerCase()));
  for (const verdict of verdicts) {
    const checked = verifyVerdict(verdict);
    if (!checked.ok) continue;
    if (verdict.verdict.rollupId !== rollupId || verdict.verdict.batchIndex !== batchIndex) continue;
    if (!trusted.has(verdict.publicKey.toLowerCase())) continue;
    roots.add(checked.stateRoot);
  }
  return decide(roots);
}
