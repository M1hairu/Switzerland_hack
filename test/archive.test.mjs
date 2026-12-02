import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pack, open } from "../src/archive.mjs";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("archive opens offline and a flipped ciphertext byte fails the hash", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bw-archive-"));
  try {
    const ciphertext = new Uint8Array([1, 2, 3, 4, 9, 8, 7, 6]);
    const contentKey = new Uint8Array(32).fill(0x7a);
    // Insertion order is not sorted, so a body hash of JSON.stringify would move.
    const body = { memo: "invoice 42", zed: 1, amount: "10", ref: "INV-42" };
    const sameBody = { ref: "INV-42", amount: "10", memo: "invoice 42", zed: 1 };

    const packed = pack({ seq: 42, ciphertext, contentKey, body }, dir);
    const otherOrder = pack({ seq: 43, ciphertext, contentKey, body: sameBody }, dir);
    assert.equal(packed.bodyHash, otherOrder.bodyHash);
    assert.equal(packed.ciphertextHash, sha256(ciphertext));
    assert.equal(packed.contentKey, Buffer.from(contentKey).toString("hex"));

    const file = path.join(dir, "42.json");
    const onDisk = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(onDisk.ciphertextHash, sha256(ciphertext));
    assert.equal(onDisk.contentKey, Buffer.from(contentKey).toString("hex"));
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(dir).mode & 0o777, 0o700);

    const fromMemory = open(packed);
    const fromDisk = open(file);
    assert.equal(fromDisk.seq, 42);
    assert.deepEqual(fromDisk.body, body);
    assert.equal(fromDisk.contentKey, packed.contentKey);
    assert.deepEqual(fromMemory.body, body);
    // Ciphertext is not an AES-GCM blob. open returns the stored body without decrypting.
    assert.equal(fromDisk.ciphertext, packed.ciphertext);

    const flipped = JSON.parse(readFileSync(file, "utf8"));
    const ct = Buffer.from(flipped.ciphertext, "hex");
    ct[0] ^= 0xff;
    flipped.ciphertext = ct.toString("hex");
    writeFileSync(file, JSON.stringify(flipped));
    assert.throws(() => open(file), /ciphertext hash/);

    const badBody = JSON.parse(JSON.stringify(onDisk));
    badBody.body.memo = "changed";
    writeFileSync(file, JSON.stringify(badBody));
    assert.throws(() => open(file), /body hash/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pack refuses the evidence directory", () => {
  const parent = mkdtempSync(path.join(tmpdir(), "bw-archive-"));
  const evidence = path.join(parent, "evidence");
  try {
    const ciphertext = new Uint8Array([1, 2, 3, 4]);
    const contentKey = new Uint8Array(32).fill(1);
    assert.throws(
      () => pack({ seq: 1, ciphertext, contentKey, body: { ref: "x" } }, evidence),
      /evidence/,
    );
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("pack refuses a seq that is not a safe non-negative integer before it names a file", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bw-archive-"));
  try {
    const input = { ciphertext: new Uint8Array([1]), contentKey: new Uint8Array(32), body: { a: 1 } };
    for (const seq of ["../x", "7", -1, 1.5, NaN, 2 ** 53, null, undefined]) {
      assert.throws(() => pack({ ...input, seq }, dir), /seq/, String(seq));
    }
    assert.throws(() => pack({ ...input, seq: "../x" }, path.join(dir, "sub")), /seq/);
    assert.equal(statSync(path.join(dir, "..", "x.json"), { throwIfNoEntry: false }), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
