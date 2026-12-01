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
  assert.equal(quorum(split), "hold");
});

test("two valid verdicts with the same state root agree", () => {
  const same = [
    signed(payload({ stateRoot: ROOT_A, ok: true }), watcherA),
    signed(payload({ stateRoot: ROOT_A, ok: false }), watcherB),
  ];
  assert.equal(quorum(same), "agree");
});

test("one valid verdict agrees; none when no valid signature remains", () => {
  assert.equal(quorum([signed(payload(), watcherA)]), "agree");
  assert.equal(quorum([]), "none");
  assert.equal(quorum([corrupt(signed(payload(), watcherA))]), "none");
  assert.equal(quorum([signed(payload(), watcherA), { publicKey: "00", signature: "11" }]), "agree");
});

test("an invalid signature is ignored and is not a disagreement", () => {
  const honest = signed(payload({ stateRoot: ROOT_A }), watcherA);
  const forged = corrupt(signed(payload({ stateRoot: ROOT_B }), watcherB));
  const wrongKey = signed(payload({ stateRoot: ROOT_B }), watcherB);
  wrongKey.publicKey = bytesToHex(watcherC.publicKey);
  assert.equal(quorum([honest, forged]), "agree");
  assert.equal(quorum([honest, wrongKey]), "agree");
  assert.equal(quorum([forged, wrongKey]), "none");
});

test("a signature over a different domain or an extra field is ignored", () => {
  const honest = signed(payload({ stateRoot: ROOT_A }), watcherA);
  const otherDomain = signed(payload({ stateRoot: ROOT_B }), watcherB, { domain: "bergwacht-verdict-v0" });
  const extraField = signed(payload({ stateRoot: ROOT_B }), watcherC);
  extraField.verdict = { ...extraField.verdict, note: "forged" };
  assert.equal(quorum([honest, otherDomain, extraField]), "agree");
  assert.equal(quorum([otherDomain, extraField]), "none");
});

test("a later valid root still splits the quorum", () => {
  const rows = [
    signed(payload({ stateRoot: ROOT_A }), watcherA),
    signed(payload({ stateRoot: ROOT_A }), watcherB),
    signed(payload({ stateRoot: ROOT_B }), watcherC),
  ];
  assert.equal(quorum(rows), "hold");
});

test("the same root in a different hex case still agrees", () => {
  const root = "ab".repeat(32);
  const lower = signed(payload({ stateRoot: root }), watcherA);
  const upper = signed(payload({ stateRoot: root.toUpperCase() }), watcherB);
  assert.equal(quorum([lower, upper]), "agree");
  assert.notEqual(root, root.toUpperCase());
});
