// ISO 11649 property sweep (#67). Fixed xorshift seed, no Math.random.
// A letter swapped for a digit (or the reverse) shifts every later place, and
// about 1 in 97 of those is another remainder-1 reference, so a flip stays
// inside digits or inside letters: every one of those must fail.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rfMake, rfValid } from "../src/compliance.mjs";

const SEED = 0x11649;
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGITS = "0123456789";
const ALPHABET = LETTERS + DIGITS;

/** Marsaglia xorshift32. Seed 0 is a fixed point, so SEED is non-zero. */
function xorshift32(seed) {
  let x = seed >>> 0;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x >>> 0;
  };
}

function flipSameClass(ch, draw) {
  const alphabet = DIGITS.includes(ch) ? DIGITS : LETTERS;
  const i = alphabet.indexOf(ch);
  const j = (i + 1 + (draw % (alphabet.length - 1))) % alphabet.length;
  return alphabet[j];
}

test("RF property: 200 fixed-seed bodies pass, a flipped character or check digit does not", () => {
  const next = xorshift32(SEED);
  for (let i = 0; i < 200; i++) {
    const len = 1 + (next() % 21);
    let body = "";
    for (let k = 0; k < len; k++) body += ALPHABET[next() % ALPHABET.length];
    if (i === 0) assert.equal(body, "XOREUDIZFZ8BFHX1V9SG6", "seed drifted");

    const ref = rfMake(body);
    assert.equal(ref.slice(4), body, body);
    assert.match(ref.slice(2, 4), /^[0-9]{2}$/);
    assert.equal(rfValid(ref), true, ref);

    const bodyAt = 4 + (next() % body.length);
    const flippedBody = `${ref.slice(0, bodyAt)}${flipSameClass(ref[bodyAt], next())}${ref.slice(bodyAt + 1)}`;
    assert.notEqual(flippedBody, ref);
    assert.equal(rfValid(flippedBody), false, flippedBody);

    for (const pos of [2, 3]) {
      const flippedCd = `${ref.slice(0, pos)}${flipSameClass(ref[pos], next())}${ref.slice(pos + 1)}`;
      assert.notEqual(flippedCd, ref);
      assert.equal(rfValid(flippedCd), false, flippedCd);
    }
  }
});
