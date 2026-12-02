// Full IVMS101 natural-person identifier (#94): one geographic address or a date and place of
// birth, plus the existing name fields, estimated into a one-recipient sealed post.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  KEM_CIPHERTEXT_SIZE, QLEDGER_MAX_POST_BYTES,
  qledgerKeypairFromSeed, kemKeypairFromSeed, signQledgerTx, encodeQledgerTx, sealEnvelope,
} from "@qorechain/rdk";
import { MAGIC, PAYER_SIG_LEN, sealInstruction } from "../src/sealed.mjs";
import { compactIvms, fit, ENVELOPE_OVERHEAD_BYTES } from "../src/ivms-full.mjs";

const POST_HEADER = MAGIC.length + 1 + 32; // BWSI | version | SHA-256 of the L2 tx
const account = "qor1" + "a".repeat(39);

const address = { street: "Bahnhofstrasse 1", postCode: "8001", town: "Zürich", country: "CH" };
const birth = { date: "1991-03-14", town: "Interlaken", country: "CH" };

const withAddress = {
  family: "Alpenrose", given: "Ana", country: "CH", account,
  geographicAddress: address,
};
const withBirth = {
  family: "Alpenrose", given: "Ana", country: "CH",
  dateAndPlaceOfBirth: birth,
};
const withBoth = { ...withAddress, dateAndPlaceOfBirth: birth };

function expectBytes(record) {
  return Buffer.byteLength(JSON.stringify(compactIvms(record))) + PAYER_SIG_LEN + KEM_CIPHERTEXT_SIZE
    + ENVELOPE_OVERHEAD_BYTES + POST_HEADER;
}

test("the estimate cites QLEDGER_MAX_POST_BYTES (6144) and one ML-KEM-1024 ciphertext (1568)", () => {
  assert.equal(QLEDGER_MAX_POST_BYTES, 6144);
  assert.equal(KEM_CIPHERTEXT_SIZE, 1568);
  assert.equal(POST_HEADER, 37);
  assert.equal(PAYER_SIG_LEN, 2420);
  const k = kemKeypairFromSeed(randomBytes(64));
  const env = sealEnvelope({ chainId: "c", rollupId: "r", epoch: 0, recipients: [{ member: "m", encapsulationKey: k.publicKey }], plaintext: new Uint8Array(10) });
  assert.equal(env.length - 10 - KEM_CIPHERTEXT_SIZE - 1, ENVELOPE_OVERHEAD_BYTES);
});

test("a natural person with a geographic address fits one recipient under 6144", () => {
  assert.deepEqual(compactIvms(withAddress), {
    f: "Alpenrose", g: "Ana", c: "CH", a: account,
    addr: { s: "Bahnhofstrasse 1", p: "8001", t: "Zürich", c: "CH" },
  });
  const r = fit(withAddress, 1);
  assert.equal(r.ok, true);
  assert.equal(r.bytes, expectBytes(withAddress));
  assert.ok(r.bytes <= QLEDGER_MAX_POST_BYTES);
  assert.ok(r.bytes > KEM_CIPHERTEXT_SIZE);
  console.log(`    one recipient, geographic address: ${r.bytes} of ${QLEDGER_MAX_POST_BYTES} bytes`);
});

test("a natural person with a date and place of birth fits one recipient under 6144", () => {
  assert.deepEqual(compactIvms(withBirth), {
    f: "Alpenrose", g: "Ana", c: "CH",
    dob: { d: "1991-03-14", t: "Interlaken", c: "CH" },
  });
  const r = fit(withBirth, 1);
  assert.equal(r.ok, true);
  assert.equal(r.bytes, expectBytes(withBirth));
  assert.ok(r.bytes <= QLEDGER_MAX_POST_BYTES);
  console.log(`    one recipient, date and place of birth: ${r.bytes} of ${QLEDGER_MAX_POST_BYTES} bytes`);
});

test("the same address record addressed to three recipients is refused", () => {
  const one = fit(withAddress, 1);
  const three = fit(withAddress, 3);
  assert.equal(one.ok, true);
  assert.equal(three.ok, false);
  assert.equal(three.bytes, one.bytes, "the estimate adds one ciphertext, then refuses any count but 1");
  for (const n of [0, 2, 4]) assert.equal(fit(withAddress, n).ok, false, `recipients ${n}`);
  assert.equal(fit(withBirth, 3).ok, false);
  console.log(`    three recipients refused; one-recipient estimate stays ${three.bytes} bytes`);
});

test("both a geographic address and a date of birth are kept when they fit", () => {
  assert.deepEqual(compactIvms(withBoth), {
    f: "Alpenrose", g: "Ana", c: "CH", a: account,
    addr: { s: "Bahnhofstrasse 1", p: "8001", t: "Zürich", c: "CH" },
    dob: { d: "1991-03-14", t: "Interlaken", c: "CH" },
  });
  const r = fit(withBoth, 1);
  assert.equal(r.ok, true);
  assert.equal(r.bytes, expectBytes(withBoth));
  assert.ok(r.bytes <= QLEDGER_MAX_POST_BYTES);
  assert.ok(r.bytes > fit(withAddress, 1).bytes);
  console.log(`    one recipient, address and birth: ${r.bytes} of ${QLEDGER_MAX_POST_BYTES} bytes`);
});

test("both identifiers are refused when the estimate exceeds 6144", () => {
  const huge = {
    ...withBoth,
    geographicAddress: { ...address, street: "x".repeat(5000) },
  };
  const r = fit(huge, 1);
  assert.equal(r.ok, false);
  assert.equal(r.bytes, expectBytes(huge));
  assert.ok(r.bytes > QLEDGER_MAX_POST_BYTES);
  console.log(`    both identifiers, oversized street: ${r.bytes} bytes, refused`);
});

test("6144 bytes is accepted and 6145 is refused", () => {
  const base = {
    family: "A", country: "CH",
    geographicAddress: { street: "s", postCode: "1", town: "T", country: "CH" },
  };
  const slack = QLEDGER_MAX_POST_BYTES - fit(base, 1).bytes;
  assert.ok(slack > 0);
  const atLimit = {
    ...base,
    geographicAddress: { ...base.geographicAddress, street: "s".repeat(1 + slack) },
  };
  const over = {
    ...base,
    geographicAddress: { ...base.geographicAddress, street: "s".repeat(2 + slack) },
  };
  const fitAt = fit(atLimit, 1);
  const fitOver = fit(over, 1);
  assert.equal(fitAt.bytes, QLEDGER_MAX_POST_BYTES);
  assert.equal(fitAt.ok, true);
  assert.equal(fitOver.bytes, QLEDGER_MAX_POST_BYTES + 1);
  assert.equal(fitOver.ok, false);
  assert.equal(fit(atLimit, 3).ok, false);
  console.log(`    boundary: ${fitAt.bytes} accepted, ${fitOver.bytes} refused`);
});

test("a given name is optional; country of birth may differ from residence", () => {
  const noGiven = {
    family: "Meier", country: "CH",
    dateAndPlaceOfBirth: { date: "1980-01-02", town: "Bern", country: "DE" },
  };
  assert.equal(compactIvms(noGiven).g, undefined);
  assert.equal(compactIvms(noGiven).dob.c, "DE");
  assert.equal(fit(noGiven, 1).ok, true);
});

test("IVMS101 refuses a record that is not one natural-person identifier", () => {
  const bad = (record, re) => assert.throws(() => fit(record, 1), re);
  bad({ given: "Ana", country: "CH", geographicAddress: address }, /family/);
  bad({ family: "Alpenrose", given: "Ana", country: "CH" }, /geographic address|date and place of birth/);
  bad({ ...withAddress, country: "ch" }, /alpha-2/);
  bad({ ...withAddress, country: "CHE" }, /alpha-2/);
  bad({ ...withAddress, country: "Switzerland" }, /alpha-2/);
  bad({ ...withAddress, geographicAddress: { ...address, country: "ch" } }, /alpha-2/);
  bad({ ...withBirth, dateAndPlaceOfBirth: { ...birth, country: "CHE" } }, /alpha-2/);
  bad({ ...withBirth, dateAndPlaceOfBirth: { ...birth, date: "14.03.1991" } }, /date/);
  bad({ ...withBirth, dateAndPlaceOfBirth: { ...birth, date: "1991-02-31" } }, /date/);
  bad({ ...withAddress, family: "Alpen\nrose" }, /control/);
  bad({ ...withAddress, geographicAddress: { ...address, street: "Bahnhof\u0000strasse" } }, /control/);
  bad({ ...withAddress, nickname: "Ani" }, /unknown/);
  bad({ ...withAddress, account: "qor1<script>" }, /account/);
  bad({ ...withAddress, geographicAddress: { street: "Bahnhofstrasse 1", postCode: "8001", country: "CH" } }, /town/);
  bad("not a record", /object/);
});

test("fit is a lower bound of the real signed one-recipient post, within 400 bytes of it", () => {
  const chainId = "qorechain-diana";
  const rollupId = "bergwacht-test";
  const ana = qledgerKeypairFromSeed(randomBytes(32));
  const ben = qledgerKeypairFromSeed(randomBytes(32));
  const benKem = kemKeypairFromSeed(randomBytes(64));
  const txBytes = encodeQledgerTx(signQledgerTx({ chainId, rollupId, ...ana, nonce: 0, to: ben.accountId, amount: 500_000 }));
  const recipients = [{ member: "qor1" + "b".repeat(38), encapsulationKey: benKem.publicKey }];
  for (const record of [withAddress, withBirth, withBoth]) {
    const post = sealInstruction({ chainId, rollupId, txBytes, body: { ivms: compactIvms(record) }, recipients, signer: ana });
    const est = fit(record, 1).bytes;
    assert.ok(est <= post.length, `estimate ${est} must not exceed the real post ${post.length}`);
    assert.ok(post.length - est < 400, `estimate ${est} is far below the real post ${post.length}`);
    console.log(`    real signed post ${post.length} bytes, lower bound ${est}`);
  }
});
