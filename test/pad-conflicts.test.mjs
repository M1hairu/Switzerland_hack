import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  qledgerKeypairFromSeed, kemKeypairFromSeed, signQledgerTx, encodeQledgerTx,
} from "@qorechain/rdk";
import { sealInstruction, openInstruction, parseInstructionPost, padToBlock, SEAL_PAD } from "../src/sealed.mjs";
import { invoiceConflicts } from "../src/conflicts.mjs";
import { makeMismatchAlert, formatMismatchAlert } from "../src/mismatch.mjs";
import { withValidityAxis } from "../src/receipt.mjs";

const chainId = "qorechain-diana";
const rollupId = "bergwacht-pad";
const ana = qledgerKeypairFromSeed(randomBytes(32));
const ben = qledgerKeypairFromSeed(randomBytes(32));
const kem = kemKeypairFromSeed(randomBytes(64));
const recipients = [{ member: "qor1benpad", encapsulationKey: kem.publicKey }];
const txBytes = encodeQledgerTx(signQledgerTx({ chainId, rollupId, ...ana, nonce: 0, to: ben.accountId, amount: 1000 }));

test("padToBlock aligns to SEAL_PAD", () => {
  const b = new Uint8Array([1, 2, 3]);
  const p = padToBlock(b, SEAL_PAD, 0);
  assert.equal(p.length % SEAL_PAD, 0);
  assert.equal(p[0], 1);
  assert.equal(p[3], 0x20);
});

test("two different memos → same sealed post length class (3-recip skipped: 1 recip)", () => {
  const a = sealInstruction({ chainId, rollupId, txBytes, recipients, body: { ref: "A", memo: "x" } });
  const b = sealInstruction({ chainId, rollupId, txBytes, recipients, body: { ref: "B", memo: "yyyyyyyyyyyy" } });
  assert.equal(a.length, b.length, `len ${a.length} vs ${b.length}`);
  const oa = openInstruction({ chainId, rollupId, post: a, member: "qor1benpad", decapsulationKey: kem.secretKey, txBytes });
  assert.equal(oa.body.ref, "A");
  assert.equal(oa.valid, true);
});

test("invoiceConflicts flags reused ref", () => {
  const pairing = { pairs: [{ i: 0, poster: "ana" }, { i: 1, poster: "ana" }] };
  const bodies = [{ ref: "INV-1", payer: "ana" }, { ref: "INV-1", payer: "ana" }];
  const c = invoiceConflicts(pairing, (p) => bodies[p.i], [{ seq: 10 }, { seq: 11 }]);
  assert.equal(c.length, 1);
  assert.equal(c[0].code, "ref-reuse");
  assert.equal(c[0].firstSeq, 10);
});

test("mismatch alert + validity axis scary cell", () => {
  const a = makeMismatchAlert({ chainId, rollupId, batchIndex: 3, field: "stateRoot", claimed: "aa", honest: "bb", firstBadSeq: 9 });
  assert.match(formatMismatchAlert(a), /stateRoot/);
  const stamp = withValidityAxis({ settlement: "BATCH_STATUS_FINALIZED", validity: "mismatch" });
  assert.equal(stamp.scary, true);
  assert.equal(stamp.settlement, "final");
});
