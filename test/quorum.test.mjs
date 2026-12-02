// #90: two signed watchtower verdicts. A split on stateRoot holds; an invalid
// signature is ignored and is not itself a disagreement.
//
// Signed bytes, same as the verdict-sign issue and not imported from it:
// SHA-256 of UTF-8 "bergwacht-verdict-v1" concatenated with the canonical JSON
// of exactly { rollupId, batchIndex, height, stateRoot, ok } (sorted keys, no
// whitespace). The ML-DSA-44 signature is over that 32-byte digest.
// A verdict file is { verdict, publicKey, signature }.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { bytesToHex, qledgerKeypairFromSeed } from "@qorechain/rdk";
import { canonical } from "../src/sealed.mjs";
import { quorum } from "../src/quorum.mjs";

const enc = new TextEncoder();
const DOMAIN = "bergwacht-verdict-v1";
const ROOT_A = "11".repeat(32);
const ROOT_B = "22".repeat(32);
const watcherA = qledgerKeypairFromSeed(new Uint8Array(32).fill(1));
const watcherB = qledgerKeypairFromSeed(new Uint8Array(32).fill(2));
const watcherC = qledgerKeypairFromSeed(new Uint8Array(32).fill(3));
const ctx = {
  rollupId: "bergwacht-1",
  batchIndex: 4,
  trustedKeys: [watcherA, watcherB, watcherC].map((k) => bytesToHex(k.publicKey)),
};

function payload(over = {}) {
  return {
    rollupId: "bergwacht-1",
    batchIndex: 4,
    height: 120,
    stateRoot: ROOT_A,
    ok: true,
    ...over,
  };
}

/** Digest the issue specifies. `domain` signs a different statement on purpose. */
function digest(body, { domain = DOMAIN } = {}) {
  const exact = {
    rollupId: body.rollupId,
    batchIndex: body.batchIndex,
    height: body.height,
    stateRoot: body.stateRoot,
    ok: body.ok,
  };
  return createHash("sha256").update(enc.encode(domain + canonical(exact))).digest();
}

function signed(body, keys, opts) {
  const verdict = {
    rollupId: body.rollupId,
    batchIndex: body.batchIndex,
    height: body.height,
    stateRoot: body.stateRoot,
    ok: body.ok,
  };
  const signature = ml_dsa44.sign(digest(body, opts), keys.secretKey);
  return { verdict, publicKey: bytesToHex(keys.publicKey), signature: bytesToHex(signature) };
}

function corrupt(verdict) {
  const last = verdict.signature.slice(-1);
  const flipped = (parseInt(last, 16) ^ 1).toString(16);
  return { ...verdict, signature: verdict.signature.slice(0, -1) + flipped };
}

test("two valid verdicts with different state roots hold", () => {
  const split = [
    signed(payload({ stateRoot: ROOT_A }), watcherA),
    signed(payload({ stateRoot: ROOT_B }), watcherB),
  ];
  assert.equal(quorum(split, ctx), "hold");
});

test("two valid verdicts with the same state root agree", () => {
  const same = [
    signed(payload({ stateRoot: ROOT_A, ok: true }), watcherA),
    signed(payload({ stateRoot: ROOT_A, ok: false }), watcherB),
  ];
  assert.equal(quorum(same, ctx), "agree");
});

test("one valid verdict agrees; none when no valid signature remains", () => {
  assert.equal(quorum([signed(payload(), watcherA)], ctx), "agree");
  assert.equal(quorum([], ctx), "none");
  assert.equal(quorum([corrupt(signed(payload(), watcherA))], ctx), "none");
  assert.equal(quorum([signed(payload(), watcherA), { publicKey: "00", signature: "11" }], ctx), "agree");
});

test("an invalid signature is ignored and is not a disagreement", () => {
  const honest = signed(payload({ stateRoot: ROOT_A }), watcherA);
  const forged = corrupt(signed(payload({ stateRoot: ROOT_B }), watcherB));
  const wrongKey = signed(payload({ stateRoot: ROOT_B }), watcherB);
  wrongKey.publicKey = bytesToHex(watcherC.publicKey);
  assert.equal(quorum([honest, forged], ctx), "agree");
  assert.equal(quorum([honest, wrongKey], ctx), "agree");
  assert.equal(quorum([forged, wrongKey], ctx), "none");
});

test("a signature over a different domain or an extra field is ignored", () => {
  const honest = signed(payload({ stateRoot: ROOT_A }), watcherA);
  const otherDomain = signed(payload({ stateRoot: ROOT_B }), watcherB, { domain: "bergwacht-verdict-v0" });
  const extraField = signed(payload({ stateRoot: ROOT_B }), watcherC);
  extraField.verdict = { ...extraField.verdict, note: "forged" };
  assert.equal(quorum([honest, otherDomain, extraField], ctx), "agree");
  assert.equal(quorum([otherDomain, extraField], ctx), "none");
});

test("a later valid root still splits the quorum", () => {
  const rows = [
    signed(payload({ stateRoot: ROOT_A }), watcherA),
    signed(payload({ stateRoot: ROOT_A }), watcherB),
    signed(payload({ stateRoot: ROOT_B }), watcherC),
  ];
  assert.equal(quorum(rows, ctx), "hold");
});

test("the same root in a different hex case still agrees", () => {
  const root = "ab".repeat(32);
  const lower = signed(payload({ stateRoot: root }), watcherA);
  const upper = signed(payload({ stateRoot: root.toUpperCase() }), watcherB);
  assert.equal(quorum([lower, upper], ctx), "agree");
  assert.notEqual(root, root.toUpperCase());
});

test("a verdict from an untrusted key with a different root does not hold (review FIX)", () => {
  const stranger = qledgerKeypairFromSeed(new Uint8Array(32).fill(9));
  const honest = signed(payload({ stateRoot: ROOT_A }), watcherA);
  const selfSigned = signed(payload({ stateRoot: ROOT_B }), stranger);
  assert.equal(quorum([honest, selfSigned], ctx), "agree");
  assert.equal(quorum([selfSigned], ctx), "none");
  const upper = { ...honest, publicKey: honest.publicKey.toUpperCase() };
  assert.equal(quorum([upper], ctx), "agree", "the file key is compared lowercased");
});

test("a verdict for a different batch or rollup is ignored (review FIX)", () => {
  const honest = signed(payload({ stateRoot: ROOT_A }), watcherA);
  const otherBatch = signed(payload({ batchIndex: 5, stateRoot: ROOT_B }), watcherA);
  const otherRollup = signed(payload({ rollupId: "bergwacht-2", stateRoot: ROOT_B }), watcherB);
  assert.equal(quorum([honest, otherBatch, otherRollup], ctx), "agree");
  assert.equal(quorum([otherBatch], ctx), "none");
  assert.equal(quorum([honest], { ...ctx, batchIndex: 5 }), "none");
});
