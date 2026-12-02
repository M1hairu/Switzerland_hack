// Mixed-script creditor references (#76). After "RF" and its two check digits
// and spaces are stripped, the body must be ASCII letters and digits only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { singleScript } from "../src/script-guard.mjs";

test("singleScript: Latin letters and digits pass, including a spaced RF reference", () => {
  for (const r of [
    "RF18539007547034",
    "RF18 5390 0754 7034",
    "  RF18ABC",
    "RF73INV20260042",
    "RF04BERGWACHT2026",
    "RF25A",
    "rf18abc",
    "Rf18abc",
    "INV20260042",
    "abc123",
    "A",
    "Z",
    "z",
    "0",
    "RF",
    "RF1",
    "RFAB",
  ]) {
    assert.equal(singleScript(r), true, r);
  }
});

test("singleScript: Cyrillic or Greek in the body fails, including a Latin lookalike mixed in", () => {
  // С U+0421 CYRILLIC CAPITAL ES, А U+0410 CYRILLIC CAPITAL A
  // Α U+0391 GREEK CAPITAL ALPHA, Ω U+03A9 GREEK CAPITAL OMEGA
  for (const r of ["RF18С39007547034", "RF73INVА2026", "RF18Α390", "RF18AΩ9", "А", "Ω", "а", "α", "RFС8ABC"]) {
    assert.equal(singleScript(r), false, r);
  }
});

test("singleScript: an empty body is false, and anything outside ASCII letters and digits fails", () => {
  for (const r of ["", "   ", "RF18", "RF18  ", "rf18", "Rf18", null, undefined]) {
    assert.equal(singleScript(r), false, String(r));
  }
  assert.equal(singleScript("RF18INV_1"), false);
  assert.equal(singleScript("INV-2026"), false);
  assert.equal(singleScript("RF18é"), false);
  assert.equal(singleScript("RF18AС9"), false);
  assert.equal(singleScript("RF18:"), false);
  assert.equal(singleScript("RF18/"), false);
  assert.equal(singleScript("RF18["), false);
  assert.equal(singleScript("RF18`"), false);
  assert.equal(singleScript("RF18{"), false);
});
