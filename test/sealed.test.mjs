import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  qledgerKeypairFromSeed, kemKeypairFromSeed, signQledgerTx, encodeQledgerTx, executeQledger,
  QledgerLedger, encodeQledgerDeposit, bytesToHex, QLEDGER_DEPOSIT_POSTER_PREFIX,
} from "@qorechain/rdk";
import { sealInstruction, parseInstructionPost, openInstruction, pairInstructions } from "../src/sealed.mjs";

const chainId = "qorechain-diana";
const rollupId = "bergwacht-test";
const ana = qledgerKeypairFromSeed(randomBytes(32));
const ben = qledgerKeypairFromSeed(randomBytes(32));
const people = Object.fromEntries(["ana", "ben", "auditor", "eve"].map((n) => {
  const k = kemKeypairFromSeed(randomBytes(64));
  return [n, { member: `qor1${n}placeholder`, ...k }];
}));
const recipients = ["ana", "ben", "auditor"].map((n) => ({ member: people[n].member, encapsulationKey: people[n].publicKey }));
const tx = signQledgerTx({ chainId, rollupId, ...ana, nonce: 0, to: ben.accountId, amount: 500_000 });
const txBytes = encodeQledgerTx(tx);
const body = { ref: "INV-2026-0042", memo: "Cheese wheels, 12 × Gruyère AOP, net 30", payeeName: "Ben's Fromagerie GmbH" };

test("seal → open by every recipient, binding checks pass", () => {
  const post = sealInstruction({ chainId, rollupId, txBytes, body, recipients });
  assert.ok(post.length <= 6144, `post is ${post.length} bytes`);
  console.log(`    sealed post: ${post.length} bytes for 3 recipients`);
  for (const n of ["ana", "ben", "auditor"]) {
    const r = openInstruction({ chainId, rollupId, post, member: people[n].member, decapsulationKey: people[n].secretKey, txBytes });
    assert.equal(r.valid, true, JSON.stringify(r.checks));
    assert.equal(r.signed, false);
    assert.equal(r.body.ref, body.ref);
    assert.equal(r.body.amount, "500000");
  }
});

test("v2 signed seal → one recipient; payerSig checks against L2 public key", () => {
  const one = [{ member: people.ben.member, encapsulationKey: people.ben.publicKey }];
  const post = sealInstruction({ chainId, rollupId, txBytes, body, recipients: one, signer: ana });
  assert.ok(post.length <= 6144, `signed post is ${post.length} bytes`);
  console.log(`    signed post: ${post.length} bytes for 1 recipient`);
  assert.equal(parseInstructionPost(post).signed, true);
  const r = openInstruction({ chainId, rollupId, post, member: people.ben.member, decapsulationKey: people.ben.secretKey, txBytes });
  assert.equal(r.signed, true);
  assert.equal(r.valid, true, JSON.stringify(r.checks));
  assert.equal(r.checks.payerSig, true);
  assert.throws(() => sealInstruction({ chainId, rollupId, txBytes, body, recipients: recipients.slice(0, 2), signer: ana }));
});

test("T5: an outsider cannot open a sealed instruction", () => {
  const post = sealInstruction({ chainId, rollupId, txBytes, body, recipients });
  assert.throws(() => openInstruction({ chainId, rollupId, post, member: people.eve.member, decapsulationKey: people.eve.secretKey, txBytes }));
  assert.throws(() => openInstruction({ chainId, rollupId, post, member: people.ana.member, decapsulationKey: people.eve.secretKey, txBytes }));
});

test("a tampered envelope does not open", () => {
  const post = sealInstruction({ chainId, rollupId, txBytes, body, recipients });
  post[post.length - 5] ^= 1;
  assert.throws(() => openInstruction({ chainId, rollupId, post, member: people.ben.member, decapsulationKey: people.ben.secretKey, txBytes }));
});

test("T11: the same post does not open under another rollup id", () => {
  const post = sealInstruction({ chainId, rollupId, txBytes, body, recipients });
  assert.throws(() => openInstruction({ chainId, rollupId: "other-rollup", post, member: people.ben.member, decapsulationKey: people.ben.secretKey, txBytes }));
});

test("pairing: bound only to the next entry, same poster, same hash", () => {
  const post = sealInstruction({ chainId, rollupId, txBytes, body, recipients });
  const dep = { poster: `${QLEDGER_DEPOSIT_POSTER_PREFIX}qor1op`, payload: encodeQledgerDeposit(ana.accountId, 3_000_000) };
  // honest: one hybrid tx from Ana's wallet carries [instruction, L2 tx]
  let r = pairInstructions([dep, { poster: "qor1ana", payload: post }, { poster: "qor1ana", payload: txBytes }]);
  assert.equal(r.pairs.length, 1); assert.equal(r.unbound.length, 0); assert.equal(r.bareTxs.length, 0);
  // front-run: Mallory copies Ana's L2 tx and posts her own instruction for it -> different poster than Ana? No:
  // Mallory posts both herself. The pair is then Mallory's, and Ana's later copy of the tx is a bare duplicate.
  const fake = sealInstruction({ chainId, rollupId, txBytes, body: { ref: "FAKE" }, recipients });
  r = pairInstructions([{ poster: "qor1mallory", payload: fake }, { poster: "qor1ana", payload: txBytes }]);
  assert.equal(r.pairs.length, 0); assert.equal(r.unbound[0].reason, "next entry has another poster");
  assert.equal(r.bareTxs.length, 1);
  // an L2 tx with no instruction is reported as bare
  r = pairInstructions([dep, { poster: "qor1ana", payload: txBytes }]);
  assert.equal(r.bareTxs.length, 1);
});

test("an instruction for another tx does not match this one", () => {
  const other = encodeQledgerTx(signQledgerTx({ chainId, rollupId, ...ana, nonce: 1, to: ben.accountId, amount: 9_000_000 }));
  const post = sealInstruction({ chainId, rollupId, txBytes: other, body, recipients });
  const r = openInstruction({ chainId, rollupId, post, member: people.auditor.member, decapsulationKey: people.auditor.secretKey, txBytes });
  assert.equal(r.checks.txHashMatchesPost, false);
});

test("qledger-v1 execution ignores sealed posts: same state root with or without them", () => {
  const post = sealInstruction({ chainId, rollupId, txBytes, body, recipients });
  const dep = { poster: `${QLEDGER_DEPOSIT_POSTER_PREFIX}x`, payload: encodeQledgerDeposit(ana.accountId, 3_000_000) };
  const plain = [dep, { poster: "qor1ana", payload: txBytes }];
  const withSeal = [dep, { poster: "qor1ana", payload: txBytes }, { poster: "qor1ana", payload: post }];
  const env = { chainId, rollupId };
  const a = executeQledger(env, new QledgerLedger(), plain);
  const b = executeQledger(env, new QledgerLedger(), withSeal);
  assert.equal(bytesToHex(a.stateRoot), bytesToHex(b.stateRoot));
  assert.ok(parseInstructionPost(post));
  assert.equal(parseInstructionPost(txBytes), undefined);
});
