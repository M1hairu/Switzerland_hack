// Expiry of a sealed instruction, read off chain height.
//
// The notAfter field lives only in the sealed instruction. The chain cannot see it,
// so this check does not drop the L2 transaction: the public payment still executes.
//
// expiryStatus({ notAfter, height }) → "none" | "valid" | "expired"
//   missing notAfter (null or undefined) → "none" (never treated as expired)
//   height <= notAfter → "valid" (height == notAfter is still inside the window)
//   height >= notAfter + 1 → "expired"
// Heights are bigint. A negative notAfter throws.

/**
 * @param {{ notAfter?: bigint|null, height?: bigint }} [p]
 * @returns {"none"|"valid"|"expired"}
 */
export function expiryStatus({ notAfter, height } = {}) {
  if (notAfter == null) return "none";
  if (typeof notAfter !== "bigint") throw new TypeError("notAfter must be a bigint height");
  if (notAfter < 0n) throw new RangeError("negative notAfter");
  if (typeof height !== "bigint") throw new TypeError("height must be a bigint");
  if (height <= notAfter) return "valid";
  return "expired";
}
