// Portable proof that an L1 executeWithdrawal paid a specific rollup withdrawal index.
// Offline shape checks do not need the chain; live verify ties hash + Merkle proof to the batch root.

import { createHash } from "node:crypto";
import { bytesToHex } from "@qorechain/rdk";

export const PASSPORT_TYPE = "bergwacht-withdrawal-passport";

/**
 * @param {object} p
 * @param {string} p.chainId
 * @param {string} p.rollupId
 * @param {number|string} p.batchIndex
 * @param {string} p.withdrawalsRoot  hex
 * @param {number|string} p.withdrawalIndex
 * @param {string} p.recipient
 * @param {string|bigint|number} p.amount
 * @param {Uint8Array[]|string[]} p.proof  Merkle siblings
 * @param {string} [p.executeTxHash]
 * @param {string} [p.replayRef]
 * @param {boolean} [p.doubleSpendRefused]
 */
export function makeWithdrawPassport(p) {
  const proofHex = (p.proof ?? []).map((x) => (typeof x === "string" ? x.replace(/^0x/, "") : bytesToHex(x)));
  return {
    type: PASSPORT_TYPE,
    version: 1,
    chainId: p.chainId,
    rollupId: p.rollupId,
    batchIndex: Number(p.batchIndex),
    withdrawalsRoot: String(p.withdrawalsRoot).replace(/^0x/, "").toLowerCase(),
    withdrawalIndex: String(p.withdrawalIndex),
    recipient: p.recipient,
    amount: String(p.amount),
    proofHex,
    executeTxHash: p.executeTxHash ?? null,
    doubleSpendRefused: Boolean(p.doubleSpendRefused),
    replayRef: p.replayRef ?? null,
    issuedAt: new Date().toISOString(),
  };
}

/** Structural checks only (no chain). */
export function checkWithdrawPassportShape(j) {
  const checks = {
    type: j?.type === PASSPORT_TYPE,
    version: j?.version === 1,
    ids: Boolean(j?.chainId && j?.rollupId),
    batch: j?.batchIndex != null && Number.isFinite(Number(j.batchIndex)),
    root: typeof j?.withdrawalsRoot === "string" && /^[0-9a-f]{64}$/i.test(j.withdrawalsRoot),
    index: j?.withdrawalIndex != null,
    recipient: typeof j?.recipient === "string" && j.recipient.startsWith("qor"),
    amount: j?.amount != null && BigInt(j.amount) >= 0n,
    proof: Array.isArray(j?.proofHex) && j.proofHex.every((h) => /^[0-9a-f]{64}$/i.test(h)),
  };
  return { valid: Object.values(checks).every(Boolean), checks };
}

/** Stable content hash for evidence cross-links. */
export function passportDigest(j) {
  const body = JSON.stringify({
    type: j.type, chainId: j.chainId, rollupId: j.rollupId, batchIndex: j.batchIndex,
    withdrawalsRoot: j.withdrawalsRoot, withdrawalIndex: j.withdrawalIndex,
    recipient: j.recipient, amount: j.amount, proofHex: j.proofHex, executeTxHash: j.executeTxHash,
  });
  return createHash("sha256").update(body).digest("hex");
}
