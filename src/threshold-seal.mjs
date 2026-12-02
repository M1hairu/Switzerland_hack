// 2-of-3 Shamir split of a 32-byte instruction content key.
//
// Each key byte is the constant term of its own degree-1 polynomial over
// GF(256), reduced by the AES polynomial 0x11b. Shares are that polynomial
// at x = 1, 2 and 3. Any two reconstruct the key. One share is refused: the
// same share is also produced by other keys. Three shares that leave the
// polynomial — a flipped byte — are refused.
//
// split(key, random32x2) takes 64 bytes of dealer randomness, two blocks of
// 32. The coefficient of x for byte i is their sum in GF(256), which is XOR.
// The content key is the input. This module does not wrap it with ML-KEM.

const KEY_LEN = 32;
const RANDOM_LEN = 64;

/** Multiply in GF(256) with the AES polynomial x^8 + x^4 + x^3 + x + 1 (0x11b). */
function gfMul(a, b) {
  let p = 0;
  for (let i = 0; i < 8; i++) {
    if (b & 1) p ^= a;
    const hi = a & 0x80;
    a = (a << 1) & 0xff;
    if (hi) a ^= 0x1b;
    b >>= 1;
  }
  return p;
}

function gfInv(a) {
  if (a === 0) throw new Error("GF(256) inverse of 0");
  // a^254 = a^-1 in this field, since a^255 = 1 for a ≠ 0.
  let r = 1;
  let x = a;
  let e = 254;
  while (e) {
    if (e & 1) r = gfMul(r, x);
    x = gfMul(x, x);
    e >>= 1;
  }
  return r;
}

function coefficient(random32x2) {
  const a = new Uint8Array(KEY_LEN);
  for (let i = 0; i < KEY_LEN; i++) a[i] = random32x2[i] ^ random32x2[KEY_LEN + i];
  return a;
}

/**
 * Split a 32-byte content key into shares at x = 1, 2 and 3.
 * @param {Uint8Array} key
 * @param {Uint8Array} random32x2 64 bytes, two 32-byte blocks
 * @returns {{ x: number, y: Uint8Array }[]}
 */
export function split(key, random32x2) {
  if (!(key instanceof Uint8Array) || key.length !== KEY_LEN) {
    throw new Error("content key must be 32 bytes");
  }
  if (!(random32x2 instanceof Uint8Array) || random32x2.length !== RANDOM_LEN) {
    throw new Error("randomness must be 64 bytes (32 × 2)");
  }
  const coeff = coefficient(random32x2);
  return [1, 2, 3].map((x) => {
    const y = new Uint8Array(KEY_LEN);
    for (let i = 0; i < KEY_LEN; i++) y[i] = key[i] ^ gfMul(coeff[i], x);
    return { x, y };
  });
}

/** Lagrange interpolation of two shares at x = 0, one byte at a time. */
function interpolate0(s1, s2) {
  const inv = gfInv(s1.x ^ s2.x);
  const c1 = gfMul(s2.x, inv);
  const c2 = gfMul(s1.x, inv);
  const out = new Uint8Array(KEY_LEN);
  for (let i = 0; i < KEY_LEN; i++) out[i] = gfMul(s1.y[i], c1) ^ gfMul(s2.y[i], c2);
  return out;
}

/**
 * Reconstruct the content key from two or three shares.
 * Three shares must lie on one degree-1 polynomial per byte.
 * @param {{ x: number, y: Uint8Array }[]} shares
 * @returns {Uint8Array}
 */
export function reconstruct(shares) {
  if (!Array.isArray(shares) || shares.length < 2) {
    const n = Array.isArray(shares) ? shares.length : 0;
    throw new Error(`threshold is 2: refusing ${n} share(s)`);
  }
  if (shares.length > 3) throw new Error("at most 3 shares");
  const seen = new Set();
  for (const share of shares) {
    const x = share?.x;
    if (x !== 1 && x !== 2 && x !== 3) throw new Error("share x must be 1, 2 or 3");
    if (seen.has(x)) throw new Error("duplicate x");
    seen.add(x);
    const y = share.y;
    if (!(y instanceof Uint8Array) || y.length !== KEY_LEN) throw new Error("share y length is not 32");
  }
  const secret = interpolate0(shares[0], shares[1]);
  if (shares.length === 3) {
    const check = interpolate0(shares[0], shares[2]);
    for (let i = 0; i < KEY_LEN; i++) {
      if (check[i] !== secret[i]) throw new Error("flipped share byte");
    }
  }
  return secret;
}
