// #215: a data receipt proves inclusion (the sealed ciphertext and the L2 payment it names sit in
// one batch's inbox range); it does not prove execution, and it carries no plaintext or key.

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { qledgerKeypairFromSeed, kemKeypairFromSeed, signQledgerTx, encodeQledgerTx, bytesToHex } from "@qorechain/rdk";
import { sealInstruction } from "../src/sealed.mjs";
import { makeDataReceipt, checkDataReceiptOffline } from "../src/data-receipt.mjs";

const env = { chainId: "qorechain-diana", rollupId: "bergwacht-test" };
const ana = qledgerKeypairFromSeed(randomBytes(32));
const ben = qledgerKeypairFromSeed(randomBytes(32));
const aud = kemKeypairFromSeed(randomBytes(64));
const IBAN = "CH5604835012345678009";
const txBytes = encodeQledgerTx(signQledgerTx({ ...env, ...ana, nonce: 0, to: ben.accountId, amount: 918_273 }));
const sealed = sealInstruction({ ...env, txBytes, recipients: [{ member: "qor1auditor", encapsulationKey: aud.publicKey }], body: { iban: IBAN } });
const entries = [
  { seq: 4, poster: "qor1ana", payload: sealed, txHash: "AB" },
  { seq: 5, poster: "qor1ana", payload: txBytes, txHash: "AB" },
];
const batch = (status, inboxEnd = 5) => ({ batchIndex: 2, status, inboxStart: 3, inboxEnd, stateRoot: "ee".repeat(32) });

test("receipt for a batch still in its window: included, not final, no execution claim", () => {
  assert.throws(() => makeDataReceipt({ ...env, seq: 4, entries, batch: batch("BATCH_STATUS_PENDING") }), /not final/);
  const r = makeDataReceipt({ ...env, seq: 4, entries, batch: batch("BATCH_STATUS_PENDING"), requireFinal: false });
  assert.equal(r.proves, "inclusion");
  assert.equal("executed" in r, false);
  const c = checkDataReceiptOffline(r, sealed, txBytes);
  assert.equal(c.included, true, JSON.stringify(c.checks));
  assert.equal(c.checks.sameBatch, true);
  assert.equal(c.checks.batchFinal, false);
  assert.equal(c.valid, false, "valid still means included AND final");
  const text = JSON.stringify(r);
  for (const s of [IBAN, "918273"]) assert.equal(text.includes(s), false, `receipt leaks ${s}`);
});

test("final batch: included and valid", () => {
  const r = makeDataReceipt({ ...env, seq: 4, entries, batch: batch("BATCH_STATUS_FINALIZED") });
  const c = checkDataReceiptOffline(r, sealed, txBytes);
  assert.equal(c.valid, true, JSON.stringify(c.checks));
  assert.equal(c.included, true);
});

test("the L2 payment outside the batch's range: not included (sameBatch fails)", () => {
  const r = makeDataReceipt({ ...env, seq: 4, entries, batch: batch("BATCH_STATUS_FINALIZED", 4) });
  const c = checkDataReceiptOffline(r, sealed, txBytes);
  assert.equal(c.checks.sameBatch, false);
  assert.equal(c.included, false);
  assert.equal(c.valid, false);
});

test("a changed ciphertext or a different L2 payment is not included", () => {
  const r = makeDataReceipt({ ...env, seq: 4, entries, batch: batch("BATCH_STATUS_FINALIZED") });
  const bad = sealed.slice(); bad[bad.length - 2] ^= 1;
  assert.equal(checkDataReceiptOffline(r, bad, txBytes).included, false);
  const other = encodeQledgerTx(signQledgerTx({ ...env, ...ana, nonce: 0, to: ben.accountId, amount: 1 }));
  assert.equal(checkDataReceiptOffline(r, sealed, other).included, false);
  assert.equal(checkDataReceiptOffline(r, sealed, undefined).included, false, "without the L2 payment, inclusion of the pair is not shown");
  assert.equal(bytesToHex(sealed).length > 0, true);
});
