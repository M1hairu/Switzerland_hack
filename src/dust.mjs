// A payer refuses a payment too small to be worth sealing.
// 1000 uQOR is 0.001 QOR. The minimum itself is payable; anything under it is dust.

/**
 * @param {object} p
 * @param {bigint} p.amountUqor
 * @param {bigint} [p.minUqor] defaults to 1000n (0.001 QOR). A negative minimum throws.
 * @returns {{ ok: boolean, reason: string }}
 */
export function checkDust({ amountUqor, minUqor = 1000n }) {
  if (typeof amountUqor !== "bigint" || typeof minUqor !== "bigint") throw new TypeError("amountUqor and minUqor must be bigint");
  if (minUqor < 0n) throw new RangeError("minUqor must not be negative");
  if (amountUqor < minUqor) return { ok: false, reason: "dust: amount is below the minimum" };
  return { ok: true, reason: "amount meets the minimum" };
}
