// #89: a watchtower verdict file is checkable from the ML-DSA-44 key alone.
// The signed message is SHA-256 of the domain "bergwacht-verdict-v1" concatenated
// with the canonical JSON of exactly { rollupId, batchIndex, height, stateRoot, ok }.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { qledgerKeypairFromSeed } from "@qorechain/rdk";
import { DOMAIN, signVerdict, verifyVerdict, verdictMessage } from "../src/verdict-sign.mjs";

const ana = qledgerKeypairFromSeed(randomBytes(32));
const eve = qledgerKeypairFromSeed(randomBytes(32));
const root = "ab".repeat(32);
const good = { ok: true, stateRoot: root, height: 9, batchIndex: 3, rollupId: "bw-1" };

function expectDigest(verdict) {
  const json = `{"batchIndex":${verdict.batchIndex},"height":${verdict.height},"ok":${verdict.ok},"rollupId":${JSON.stringify(verdict.rollupId)},"stateRoot":${JSON.stringify(verdict.stateRoot)}}`;
  return createHash("sha256").update(`bergwacht-verdict-v1${json}`).digest("hex");
}

const hex = (u8) => Buffer.from(u8).toString("hex");

test("domain and canonical digest: sorted keys, no whitespace, domain prefix", () => {
  assert.equal(DOMAIN, "bergwacht-verdict-v1");
  const unsorted = { ok: false, stateRoot: root, height: 9, batchIndex: 3, rollupId: "bw-1" };
  const otherOrder = { rollupId: "bw-1", batchIndex: 3, height: 9, stateRoot: root, ok: false };
  assert.equal(hex(verdictMessage(unsorted)), expectDigest(unsorted));
  assert.equal(hex(verdictMessage(otherOrder)), hex(verdictMessage(unsorted)));
});

test("honest signature verifies after a JSON file round-trip", () => {
  const input = { ...good };
  const signed = signVerdict(input, ana);
  input.stateRoot = "cd".repeat(32);
  const file = JSON.parse(JSON.stringify(signed));
  assert.equal(file.publicKey, hex(ana.publicKey));
  assert.equal(file.signature.length, 2420 * 2);
  assert.equal(file.publicKey.length, 1312 * 2);
  assert.deepEqual(file.verdict, {
    rollupId: "bw-1", batchIndex: 3, height: 9, stateRoot: root, ok: true,
  });
  const r = verifyVerdict(file, ana.publicKey);
  assert.equal(r.ok, true);
  assert.equal(r.reason, undefined);
  assert.equal(verifyVerdict(signed, ana.publicKey).ok, true, "signing copies the verdict");
});

test("ok false is a real boolean verdict, not rejected", () => {
  const file = signVerdict({ ...good, ok: false }, ana);
  assert.equal(verifyVerdict(file, ana.publicKey).ok, true);
  assert.equal(file.verdict.ok, false);
});

test("flipped stateRoot is rejected", () => {
  const file = signVerdict(good, ana);
  const flipped = file.verdict.stateRoot.slice(0, -1) + (file.verdict.stateRoot.endsWith("b") ? "c" : "b");
  file.verdict = { ...file.verdict, stateRoot: flipped };
  const r = verifyVerdict(file, ana.publicKey);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "bad signature");
});

test("wrong ML-DSA-44 key is rejected", () => {
  const file = signVerdict(good, ana);
  file.publicKey = hex(eve.publicKey);
  const r = verifyVerdict(file, ana.publicKey);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "unexpected key");
});

test("eve signs a false verdict with her own key and puts it in the file: refused (review FIX)", () => {
  const file = JSON.parse(JSON.stringify(signVerdict({ ...good, ok: false }, eve)));
  assert.equal(file.publicKey, hex(eve.publicKey));
  const r = verifyVerdict(file, ana.publicKey);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "unexpected key");
  assert.equal(verifyVerdict(signVerdict(good, ana)).ok, false, "no expected key, no trust");
});

test("extra field is rejected and cannot be signed", () => {
  const file = signVerdict(good, ana);
  file.verdict = { ...file.verdict, watcher: "qor1eve" };
  const r = verifyVerdict(file, ana.publicKey);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "extra field");
  assert.throws(() => signVerdict({ ...good, watcher: "qor1eve" }, ana), /extra field/);
});

test("bit-flipped and truncated signatures are rejected without throwing", () => {
  const file = signVerdict(good, ana);
  const chars = file.signature.split("");
  chars[10] = chars[10] === "a" ? "b" : "a";
  file.signature = chars.join("");
  const flipped = verifyVerdict(file, ana.publicKey);
  assert.equal(flipped.ok, false);
  assert.equal(flipped.reason, "bad signature");
  file.signature = file.signature.slice(0, 20);
  const short = verifyVerdict(file, ana.publicKey);
  assert.equal(short.ok, false);
  assert.equal(short.reason, "bad signature");
});

test("ok, stateRoot, integers and missing fields are refused", () => {
  const file = signVerdict(good, ana);
  const cases = [
    [{ ...file.verdict, ok: 1 }, "ok must be a boolean"],
    [{ ...file.verdict, ok: "true" }, "ok must be a boolean"],
    [{ ...file.verdict, stateRoot: "ab" }, "stateRoot must be 64 hex chars"],
    [{ ...file.verdict, stateRoot: "g".repeat(64) }, "stateRoot must be 64 hex chars"],
    [{ ...file.verdict, batchIndex: "3" }, "batchIndex must be a non-negative integer"],
    [{ ...file.verdict, batchIndex: -1 }, "batchIndex must be a non-negative integer"],
    [{ ...file.verdict, batchIndex: 1.5 }, "batchIndex must be a non-negative integer"],
    [{ ...file.verdict, height: -1 }, "height must be a non-negative integer"],
    [{ ...file.verdict, height: 1.5 }, "height must be a non-negative integer"],
    [{ ...file.verdict, rollupId: 1 }, "rollupId must be a string"],
  ];
  for (const [verdict, reason] of cases) {
    const r = verifyVerdict({ ...file, verdict }, ana.publicKey);
    assert.equal(r.ok, false, reason);
    assert.equal(r.reason, reason);
  }
  const { rollupId: _drop, ...missing } = file.verdict;
  assert.equal(verifyVerdict({ ...file, verdict: missing }, ana.publicKey).reason, "missing field");
  assert.equal(verifyVerdict(null, ana.publicKey).reason, "bad file");
  assert.equal(verifyVerdict({ verdict: file.verdict, publicKey: file.publicKey }, ana.publicKey).reason, "bad file");
});
