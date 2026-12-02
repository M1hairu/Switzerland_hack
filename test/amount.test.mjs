// QOR → uQOR (#64). Decimal strings become integer base units by string math.
// Number() is unsafe past 2^53 and mis-rounds some 6-decimal values.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseQor } from "../src/amount.mjs";

const rejects = (q) => assert.throws(() => parseQor(q), /bad amount/, JSON.stringify(q));

test("parses a QOR decimal to integer uQOR, including past 2^53", () => {
  assert.equal(parseQor("0.000001"), 1n);
  assert.equal(parseQor("1"), 1_000_000n);
  assert.equal(parseQor("1.23"), 1_230_000n);
  assert.equal(parseQor("1.230000"), 1_230_000n);
  assert.equal(parseQor("9007199254740993"), 9007199254740993n * 1_000_000n);
});

test("rejects a 7th decimal, exponent, hex, sign, leading zeros, zero and empty", () => {
  for (const q of ["0.0000004", "1e-6", "0x10", "+1", "01.5", "01", "00", "0", "0.0", "0.000000", ""]) {
    rejects(q);
  }
});

test("CLI toUqor calls parseQor and does not use Number", () => {
  const src = readFileSync(new URL("../bin/bergwacht.mjs", import.meta.url), "utf8");
  assert.match(src, /import \{ parseQor \} from "\.\.\/src\/amount\.mjs";/);
  const fn = src.match(/const toUqor = \(q\) => parseQor\(q\);/)
    ?? src.match(/const toUqor = \(q\) => \{[\s\S]*?\n\};/);
  assert.ok(fn, "toUqor missing");
  assert.match(fn[0], /parseQor\(q\)/);
  assert.doesNotMatch(fn[0], /Number\s*\(/);
});
