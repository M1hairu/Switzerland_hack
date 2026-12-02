// #68: leiValid against ISO 17442, computed here with BigInt rather than the running
// mod-97 in src/compliance.mjs. Fixed xorshift seed — not Math.random.
import { test } from "node:test";
import assert from "node:assert/strict";
import { leiValid } from "../src/compliance.mjs";

const ALPH = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGITS = "0123456789";
const SEED = 0x17442;
const SWEEP = 200;

function xorshift32(seed) {
  let x = seed >>> 0;
  if (x === 0) throw new Error("xorshift32 seed must be non-zero");
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x >>> 0;
  };
}

/** Uniform in 0..n-1. Rejects the biased tail so the low bits of xorshift are not used raw. */
function uniform(rng, n) {
  const limit = Math.floor(2 ** 32 / n) * n;
  let v;
  do {
    v = rng();
  } while (v >= limit);
  return v % n;
}

/** A=10 … Z=35, concatenated the way ISO/IEC 7064 (mod 97-10) reads the code. */
function expanded(s) {
  let digits = "";
  for (const ch of String(s)) {
    const v = ALPH.indexOf(ch);
    if (v < 0) return null;
    digits += String(v);
  }
  return digits;
}

/** Two check characters: 98 − (body ‖ "00" mod 97), zero-padded, as ISO 17442 specifies. */
function iso17442Check(body) {
  if (!/^[A-Z0-9]{18}$/.test(body)) throw new Error(`not an 18-character LEI body: ${body}`);
  const cd = 98n - (BigInt(expanded(body) + "00") % 97n);
  return String(cd).padStart(2, "0");
}

function residue1(lei) {
  const digits = expanded(lei);
  return digits !== null && BigInt(digits) % 97n === 1n;
}

const replaceAt = (s, i, ch) => s.slice(0, i) + ch + s.slice(i + 1);

function otherFrom(pool, ch, rng) {
  let nch;
  do {
    nch = pool[uniform(rng, pool.length)];
  } while (nch === ch);
  return nch;
}

test("leiValid matches ISO 17442 mod 97 on a fixed-seed sweep", () => {
  const demo = "BERGWACHTDEMO0000019";
  assert.equal(iso17442Check(demo.slice(0, 18)), "19");

  const rng = xorshift32(SEED);
  const bodies = [demo.slice(0, 18), "0".repeat(18), "A".repeat(18), "Z".repeat(18)];
  for (let n = 0; n < SWEEP; n++) {
    let body = "";
    for (let i = 0; i < 18; i++) body += ALPH[uniform(rng, ALPH.length)];
    bodies.push(body);
  }

  // A letter in a check-digit position can still be ≡ 1 (mod 97), because a letter is two
  // decimal places and 97 is prime. ISO 17442 still requires the check characters to be digits.
  let letterCheckCollision = 0;

  for (const body of bodies) {
    const lei = body + iso17442Check(body);
    assert.equal(residue1(lei), true, lei);
    assert.equal(leiValid(lei), true, lei);

    // Same class only (digit→digit, letter→letter). The place-value weight is a power of 10,
    // coprime to 97, and the value gap is at most 25, so the residue cannot stay 1.
    const i = uniform(rng, lei.length);
    const pool = i >= 18 || lei[i] <= "9" ? DIGITS : LETTERS;
    const mutated = replaceAt(lei, i, otherFrom(pool, lei[i], rng));
    assert.equal(residue1(mutated), false, mutated);
    assert.equal(leiValid(mutated), false, mutated);

    // Off-by-one on the last check digit: residue 1 becomes 2 (or 1−9 when the digit wraps).
    const bumped = replaceAt(lei, 19, String((Number(lei[19]) + 1) % 10));
    assert.equal(residue1(bumped), false, bumped);
    assert.equal(leiValid(bumped), false, bumped);

    // parseInt(ch, 36) is case-blind, so a lower-case letter keeps the residue and only the
    // uppercase shape check can refuse it.
    const letterAt = lei.search(/[A-Z]/);
    if (letterAt >= 0) {
      const lower = replaceAt(lei, letterAt, lei[letterAt].toLowerCase());
      assert.equal(leiValid(lower), false, lower);
    }

    for (const L of LETTERS) {
      const trial = replaceAt(lei, 19, L);
      if (residue1(trial)) letterCheckCollision++;
      assert.equal(leiValid(trial), false, trial);
    }
  }

  assert.ok(letterCheckCollision > 0, "sweep found no check digit whose letter form is still ≡ 1 (mod 97)");
});
