// QOR display amount → integer uQOR (10^6). String and bigint math only.
// Number() is past the safe integer range at 2^53 and mis-rounds some 6-decimal values.

const SCALE = 6;
const SHAPE = /^[0-9]+(\.[0-9]{1,6})?$/;

/**
 * Decimal QOR string → uQOR.
 * Accepts `^[0-9]+(\.[0-9]{1,6})?$` and rejects empty, signs, exponent notation,
 * a 7th decimal place, leading zeros on the integer part (other than a single 0), and zero.
 * @param {string} q
 * @returns {bigint}
 */
export function parseQor(q) {
  if (typeof q !== "string" || !SHAPE.test(q)) throw new Error(`bad amount: ${q}`);
  const dot = q.indexOf(".");
  const whole = dot === -1 ? q : q.slice(0, dot);
  const frac = dot === -1 ? "" : q.slice(dot + 1);
  if (whole.length > 1 && whole.startsWith("0")) throw new Error(`bad amount: ${q}`);
  const u = BigInt(whole + frac.padEnd(SCALE, "0"));
  if (u === 0n) throw new Error(`bad amount: ${q}`);
  return u;
}
