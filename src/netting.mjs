// Bilateral net: one transfer per unordered pair, or nothing when the two directions cancel.
// Each account's signed uqor delta matches the gross list. A payment to oneself is refused.

/**
 * @param {Array<{ from: string, to: string, amountUqor: bigint }>} transfers
 * @returns {Array<{ from: string, to: string, amountUqor: bigint }>}
 *   Stable order: `from`, then `to`. At most one row per unordered pair; `amountUqor` is positive.
 */
export function plan(transfers) {
  /** @type {Map<string, { lo: string, hi: string, net: bigint }>} `net` is the signed flow lo → hi. */
  const pairs = new Map();
  for (const t of transfers) {
    if (t.from === t.to) throw new Error("self-transfer");
    const amount = BigInt(t.amountUqor);
    if (amount <= 0n) throw new Error("amount must be positive");
    const loFirst = t.from < t.to;
    const lo = loFirst ? t.from : t.to;
    const hi = loFirst ? t.to : t.from;
    const key = JSON.stringify([lo, hi]);
    const row = pairs.get(key) ?? { lo, hi, net: 0n };
    row.net += loFirst ? amount : -amount;
    pairs.set(key, row);
  }
  const out = [];
  for (const { lo, hi, net } of pairs.values()) {
    if (net === 0n) continue;
    if (net > 0n) out.push({ from: lo, to: hi, amountUqor: net });
    else out.push({ from: hi, to: lo, amountUqor: -net });
  }
  out.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0));
  return out;
}
