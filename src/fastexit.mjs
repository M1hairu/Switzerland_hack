// Fast-exit quoting and LP risk controls.
// Before the user posts a fastexit, `quote` says whether the LP would pay and why not.
// Before the LP pays, `assertLpCanPay` enforces a max open exposure (sum of unpaid fronts).

import { bytesToHex, kemKeyFingerprint } from "@qorechain/rdk";

/** Open LP exposure in uqor: fronts paid that have not yet been collected via withdraw. */
export function openExposure(lpPaid = {}) {
  let n = 0n;
  for (const row of Object.values(lpPaid)) {
    if (row?.collected) continue;
    n += BigInt(row.paid ?? row.amount ?? 0);
  }
  return n;
}

/**
 * @param {object} p
 * @param {bigint} p.amountUqor
 * @param {number} p.feeBps
 * @param {Record<string, object>} p.lpPaid
 * @param {bigint} p.maxExposureUqor
 * @param {string} [p.lpKemFpOnChain]  hex fingerprint from registry
 * @param {string} [p.lpKemFpPinned]   optional pin from local state
 */
export function quoteFastExit({ amountUqor, feeBps = 50, lpPaid = {}, maxExposureUqor, lpKemFpOnChain, lpKemFpPinned }) {
  const pay = (amountUqor * BigInt(10_000 - Number(feeBps))) / 10_000n;
  const open = openExposure(lpPaid);
  const reasons = [];
  if (amountUqor <= 0n) reasons.push("amount must be positive");
  if (feeBps < 0 || feeBps >= 10_000) reasons.push("fee-bps out of range");
  if (maxExposureUqor !== undefined && open + pay > maxExposureUqor) {
    reasons.push(`LP exposure would be ${open + pay} uqor, cap is ${maxExposureUqor}`);
  }
  if (lpKemFpPinned && lpKemFpOnChain && lpKemFpPinned.toLowerCase() !== lpKemFpOnChain.toLowerCase()) {
    reasons.push("LP ML-KEM key on chain does not match the pinned fingerprint");
  }
  return {
    ok: reasons.length === 0,
    amountUqor: String(amountUqor),
    payUqor: String(pay),
    feeBps: Number(feeBps),
    openExposureUqor: String(open),
    maxExposureUqor: maxExposureUqor !== undefined ? String(maxExposureUqor) : null,
    lpKemFpOnChain: lpKemFpOnChain ?? null,
    lpKemFpPinned: lpKemFpPinned ?? null,
    reasons,
  };
}

export function assertLpCanPay(quote) {
  if (!quote.ok) throw new Error(`LP refuses fast exit: ${quote.reasons.join("; ")}`);
}

export function fingerprintKem(publicKey) {
  return bytesToHex(kemKeyFingerprint(publicKey));
}
