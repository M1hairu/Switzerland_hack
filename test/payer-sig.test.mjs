// #59: negative tests for the v2 payer signature (ML-DSA-44 over the JSON body).
// A forged or wrong signature must give checks.payerSig === false and valid === false,
// and valid is what the server (src/server.mjs row.opened.valid) and the CLI report.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import {
  qledgerKeypairFromSeed, kemKeypairFromSeed, signQledgerTx, encodeQledgerTx, sealEnvelope,
} from "@qorechain/rdk";
import { sealInstruction, openInstruction, parseInstructionPost, MAGIC, PAYER_SIG_LEN } from "../src/sealed.mjs";

const chainId = "qorechain-diana";
const rollupId = "bergwacht-test";
const ana = qledgerKeypairFromSeed(randomBytes(32));
const ben = qledgerKeypairFromSeed(randomBytes(32));
const eve = qledgerKeypairFromSeed(randomBytes(32));
const kem = kemKeypairFromSeed(randomBytes(64));
const member = "qor1benplaceholder";
const recipients = [{ member, encapsulationKey: kem.publicKey }];
const txBytes = encodeQledgerTx(signQledgerTx({ chainId, rollupId, ...ana, nonce: 0, to: ben.accountId, amount: 500_000 }));
const enc = new TextEncoder();

const good = sealInstruction({ chainId, rollupId, txBytes, body: { ref: "INV-1", memo: "cheese" }, recipients, signer: ana });
const open = (post) => openInstruction({ chainId, rollupId, post, member, decapsulationKey: kem.secretKey, txBytes });
const opened = open(good);
const jsonBytes = enc.encode(JSON.stringify(opened.body)); // same bytes that were signed

/** A v2 post with the same header (txHash) as `good` but an arbitrary plaintext. */
function forge(plaintext) {
  const envelope = sealEnvelope({ chainId, rollupId, epoch: 0, recipients, plaintext });
  const head = good.slice(0, MAGIC.length + 33);
  const post = new Uint8Array(head.length + envelope.length);
  post.set(head, 0);
  post.set(envelope, head.length);
  assert.equal(parseInstructionPost(post).signed, true);
  return post;
}
const cat = (sig, json) => { const p = new Uint8Array(sig.length + json.length); p.set(sig, 0); p.set(json, sig.length); return p; };

function assertRejected(post, label) {
  let r;
  try { r = open(post); } catch { return; } // refusing to open at all is also a rejection
  assert.equal(r.signed, true, label);
  assert.equal(r.checks.payerSig, false, `${label}: payerSig`);
  assert.equal(r.valid, false, `${label}: valid`);
}

test("positive: honest v2 post has payerSig true and valid true", () => {
  assert.equal(opened.signed, true);
  assert.equal(opened.checks.payerSig, true);
  assert.equal(opened.valid, true);
  // the forge helper with the honest pieces is accepted, so the negatives below fail only for their defect
  assert.equal(open(forge(cat(ml_dsa44.sign(jsonBytes, ana.secretKey), jsonBytes))).checks.payerSig, true);
});

test("(a) a signature over another body is rejected", () => {
  const other = enc.encode(JSON.stringify({ ...opened.body, memo: "something else" }));
  assertRejected(forge(cat(ml_dsa44.sign(other, ana.secretKey), jsonBytes)), "sig over other body");
});

test("(b) a signature by a key other than the L2 tx sender is rejected", () => {
  assertRejected(forge(cat(ml_dsa44.sign(jsonBytes, eve.secretKey), jsonBytes)), "sig by eve");
});

test("(c) zeroed, truncated and bit-flipped signatures are rejected", () => {
  assertRejected(forge(cat(new Uint8Array(PAYER_SIG_LEN), jsonBytes)), "zeroed");
  const sig = ml_dsa44.sign(jsonBytes, ana.secretKey);
  // Truncated and missing signatures shift the JSON, so opening fails at JSON.parse (sealed.mjs:129)
  // before payerSig is checked. These stay green under a verify→true mutant; the zeroed and
  // bit-flipped cases, plus (a) and (b), are the ones that kill it.
  assertRejected(forge(cat(sig.slice(0, PAYER_SIG_LEN - 100), jsonBytes)), "truncated");
  assertRejected(forge(jsonBytes), "signature missing");
  const flipped = sig.slice(); flipped[10] ^= 1;
  assertRejected(forge(cat(flipped, jsonBytes)), "bit flipped");
});

test("a v2 post opened without the L2 tx is never payer-authenticated", () => {
  const r = openInstruction({ chainId, rollupId, post: good, member, decapsulationKey: kem.secretKey });
  assert.equal(r.checks.payerSig, false);
  assert.equal(r.valid, false);
});
