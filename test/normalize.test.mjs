// NFKC for Travel Rule names (#75): composed and decomposed forms seal as the same bytes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkTravelRule } from "../src/compliance.mjs";
import { normalizeParty } from "../src/normalize.mjs";

const ana = "qor1" + "a".repeat(39);
const ben = "qor1" + "b".repeat(39);
const other = { n: "Ben", a: ben };

test("NFC and NFD of é become one canonical form and the same sealed bytes", () => {
  assert.equal(Buffer.from("Caf\u00e9").equals(Buffer.from("Cafe\u0301")), false);
  const nfc = normalizeParty({ f: "Caf\u00e9", g: "Ana", c: "CH", a: ana });
  const nfd = normalizeParty({ f: "Cafe\u0301", g: "Ana", c: "CH", a: ana });
  assert.equal(nfc.f, "Caf\u00e9");
  assert.equal(nfd.f, "Caf\u00e9");
  assert.deepEqual(nfc, nfd);
  assert.equal(Buffer.from(JSON.stringify(nfc)).equals(Buffer.from(JSON.stringify(nfd))), true);
  assert.deepEqual(checkTravelRule({ o: nfc, b: other }), []);
  assert.deepEqual(checkTravelRule({ o: nfd, b: other }), []);
});

test("NFKC folds compatibility characters and does not strip letters", () => {
  // ﬁ (U+FB01) is one compatibility ligature. NFKC expands it to the letters f and i; NFC would not.
  assert.equal(normalizeParty({ f: "ﬁrm", a: ana }).f, "firm");
  assert.equal(normalizeParty({ n: "\uFF22en", a: ben }).n, "Ben");
  assert.equal(normalizeParty({ f: "Rose", g: "\uFF21na", a: ana }).g, "Ana");
  const plain = normalizeParty({ f: "Alpenrose", g: "Ana", a: ana });
  assert.equal(plain.f, "Alpenrose");
  assert.equal(plain.g, "Ana");
});

test("normalizeParty returns a copy and leaves non-name fields unchanged", () => {
  const party = { f: "Cafe\u0301", g: "Ana", c: "CH", a: ana };
  const out = normalizeParty(party);
  assert.notEqual(out, party);
  assert.equal(party.f, "Cafe\u0301");
  assert.equal(out.c, "CH");
  assert.equal(out.a, ana);
  const legal = { n: "Cafe\u0301 GmbH", l: "BERGWACHTDEMO0000019", c: "LI", a: ben };
  const outL = normalizeParty(legal);
  assert.equal(outL.n, "Caf\u00e9 GmbH");
  assert.equal(outL.l, "BERGWACHTDEMO0000019");
  assert.equal(outL.c, "LI");
  assert.equal(legal.n, "Cafe\u0301 GmbH");
});

test("a C0 control left in a name still throws, via the compliance checker", () => {
  assert.throws(() => normalizeParty({ f: "Al\u0000penrose", a: ana }), /originator family name contains control characters/);
  assert.throws(() => normalizeParty({ f: "Rose", g: "A\u0007na", a: ana }), /originator given name contains control characters/);
  assert.throws(() => normalizeParty({ n: "Ben\u0001", a: ben }), /originator legal name contains control characters/);
  assert.throws(() => normalizeParty({ f: "\u0000", a: ana }), /control characters/);
});

test("only a control is rejected: a name that fails no control check is still returned", () => {
  const out = normalizeParty({ f: "Cafe\u0301" });
  assert.equal(out.f, "Caf\u00e9");
  assert.ok(checkTravelRule({ o: out, b: { f: "Ok", a: "ok" } }).some((e) => /account/.test(e)));
});
