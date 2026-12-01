// Sum of verified L2 balances: the liabilities figure a solvency check compares with escrow.
// A row is one account witness `{ account, balance, proofOk }`. Only rows whose proof checked
// are added, as bigint. A negative balance is not a balance; it throws instead of being skipped.

/**
 * @param {Array<{ account: string, balance: bigint|number|string, proofOk: boolean }>} rows
 * @returns {bigint}
 */
export function sumLiabilities(rows) {
  let total = 0n;
  for (const row of rows) {
    const balance = BigInt(row.balance);
    if (balance < 0n) throw new Error("negative balance");
    if (row.proofOk) total += balance;
  }
  return total;
}
