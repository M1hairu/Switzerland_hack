// Watchtower coverage receipts: a portable ML-DSA-87-signed claim that a batch's
// sealed-payment coverage looked a certain way under independent replay.
// Settlement (final/pending/rejected) and coverage (complete / missing-seal / retired-kem)
// are separate axes on one document.

import { createHash } from "node:crypto";
import { bytesToHex } from "@qorechain/rdk";

const enc = new TextEncoder();

export function canonicalCoverage(body) {
  const keys = Object.keys(body).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${JSON.stringify(body[k])}`).join(",")}}`;
}

export function coverageMessage(body) {
  return enc.encode(`bergwacht/watch-coverage/v1\n${canonicalCoverage(body)}`);
}

/**
 * @param {object} p
 * @param {string} p.chainId
 * @param {string} p.rollupId
 * @param {number} p.batchIndex
 * @param {string} p.batchStatus
 * @param {boolean|null} p.rootsMatch  null if rejected without re-exec
 * @param {number} p.sealed
 * @param {number} p.bare
 * @param {number} p.unbound
 * @param {number} p.toAuditor
 * @param {number} p.stale
 * @param {string} p.watcher
 */
export function makeCoverageBody(p) {
  let coverage = "complete";
  if (p.bare > 0 || p.unbound > 0) coverage = "missing-seal";
  else if (p.stale > 0) coverage = "retired-kem";
  return {
    type: "bergwacht-coverage-receipt",
    v: 1,
    chainId: p.chainId,
    rollupId: p.rollupId,
    batchIndex: Number(p.batchIndex),
    settlement: p.batchStatus,
    rootsMatch: p.rootsMatch,
    coverage,
    sealed: p.sealed,
    bare: p.bare,
    unbound: p.unbound,
    toAuditor: p.toAuditor,
    stale: p.stale,
    watcher: p.watcher,
    issuedAt: new Date().toISOString(),
  };
}

export function fingerprintCoverage(body) {
  const { issuedAt: _i, mldsa87: _s, watcherPublicKey: _k, ...rest } = body;
  return createHash("sha256").update(enc.encode(canonicalCoverage(rest))).digest("hex");
}

export { bytesToHex };
