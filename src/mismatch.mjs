// Named mismatch alerts: claimed vs honest field for watchtower / dashboard drama.

/**
 * @param {object} p
 * @param {number} p.batchIndex
 * @param {string} p.field
 * @param {string} p.claimed
 * @param {string} p.honest
 * @param {number} [p.firstBadSeq]
 * @param {string} [p.rollupId]
 * @param {string} [p.chainId]
 */
export function makeMismatchAlert(p) {
  return {
    type: "bergwacht-mismatch-alert",
    v: 1,
    chainId: p.chainId,
    rollupId: p.rollupId,
    batchIndex: Number(p.batchIndex),
    field: String(p.field),
    claimed: String(p.claimed),
    honest: String(p.honest),
    firstBadSeq: p.firstBadSeq != null ? Number(p.firstBadSeq) : null,
    issuedAt: new Date().toISOString(),
  };
}

export function formatMismatchAlert(a) {
  return `batch ${a.batchIndex}: ${a.field} claimed ${a.claimed} ≠ honest ${a.honest}`
    + (a.firstBadSeq != null ? ` (first bad seq #${a.firstBadSeq})` : "");
}
