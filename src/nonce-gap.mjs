// Nonce continuity for replay consumers. For each account, every integer from 0
// through the highest nonce seen is either present once, missing (a gap), or
// used by more than one transaction (a collision).

/**
 * @param {{ account: string, nonce: bigint, seq: number }[]} txs
 * @returns {{
 *   gaps: { account: string, nonce: bigint }[],
 *   collisions: { account: string, nonce: bigint, seqs: number[] }[],
 * }}
 */
export function scan(txs) {
  /** @type {Map<string, Map<bigint, number[]>>} */
  const groups = new Map();
  for (const tx of txs) {
    if (typeof tx.nonce !== "bigint" || tx.nonce < 0n) throw new TypeError("nonce must be a non-negative bigint");
    let nonces = groups.get(tx.account);
    if (!nonces) {
      nonces = new Map();
      groups.set(tx.account, nonces);
    }
    const seqs = nonces.get(tx.nonce);
    if (seqs) seqs.push(tx.seq);
    else nonces.set(tx.nonce, [tx.seq]);
  }

  const gaps = [];
  const collisions = [];
  for (const [account, nonces] of groups) {
    let max = 0n;
    for (const nonce of nonces.keys()) if (nonce > max) max = nonce;
    if (max - BigInt(nonces.size) > 4096n) throw new RangeError(`nonce gap too large to list for ${account}`);
    for (let n = 0n; n <= max; n++) {
      const seqs = nonces.get(n);
      if (!seqs) gaps.push({ account, nonce: n });
      else if (seqs.length > 1) collisions.push({ account, nonce: n, seqs: seqs.slice() });
    }
  }
  return { gaps, collisions };
}
