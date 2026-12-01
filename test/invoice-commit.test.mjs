import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { commit, bind, verify } from "../src/invoice-commit.mjs";

const invoice = new TextEncoder().encode("INV-79\nqty=2\nchf=40.00\n");
const sha256 = (bytes) => new Uint8Array(createHash("sha256").update(bytes).digest());
const hex = (bytes) => Buffer.from(bytes).toString("hex");

test("commit is the 32-byte sha256 of the invoice file", () => {
  const digest = commit(invoice);
  assert.ok(digest instanceof Uint8Array);
  assert.equal(digest.length, 32);
  assert.deepEqual(digest, sha256(invoice));
  assert.equal(hex(commit(new Uint8Array())), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(hex(commit(new TextEncoder().encode("abc"))), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("bind puts the hex digest on the body and leaves the file off it", () => {
  const body = { ref: "INV-79", memo: "alpine hut" };
  const bound = bind(body, sha256(invoice));
  assert.deepEqual(bound, {
    ref: "INV-79",
    memo: "alpine hut",
    invoiceSha256: hex(sha256(invoice)),
  });
  assert.equal(JSON.stringify(bound).includes("qty=2"), false);
  assert.equal(body.invoiceSha256, undefined);
});

test("verify accepts the matching file and rejects one flipped byte", () => {
  const body = bind({ ref: "INV-79" }, commit(invoice));
  assert.equal(verify(body, invoice), true);
  assert.equal(verify({ ...body, invoiceSha256: body.invoiceSha256.toUpperCase() }, invoice), true);

  const last = new Uint8Array(invoice);
  last[last.length - 1] ^= 0x01;
  assert.equal(verify(body, last), false);

  const first = new Uint8Array(invoice);
  first[0] ^= 0xff;
  assert.equal(verify(body, first), false);

  const almost = body.invoiceSha256.slice(0, -1) + (body.invoiceSha256.at(-1) === "a" ? "b" : "a");
  assert.equal(verify({ ...body, invoiceSha256: almost }, invoice), false);
  const early = (body.invoiceSha256[0] === "a" ? "b" : "a") + body.invoiceSha256.slice(1);
  assert.equal(verify({ ...body, invoiceSha256: early }, invoice), false);
  assert.equal(verify({ ...body, invoiceSha256: body.invoiceSha256.slice(0, 16) }, invoice), false);
  assert.equal(verify({ ref: "INV-79" }, invoice), false);
});

test("bind refuses a digest that is not 32 bytes", () => {
  const body = { ref: "INV-79" };
  assert.throws(() => bind(body, new Uint8Array(31)), /32/);
  assert.throws(() => bind(body, new Uint8Array(33)), /32/);
  assert.throws(() => bind(body, new Uint8Array(0)), /32/);
  assert.throws(() => bind(body, "ab".repeat(32)), /32/);
  assert.throws(() => bind(body, "a".repeat(32)), /32/);
  assert.equal(body.invoiceSha256, undefined);
});
