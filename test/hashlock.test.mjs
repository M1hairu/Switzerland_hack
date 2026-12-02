import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { lock, status } from "../src/hashlock.mjs";

const sha256 = (b) => new Uint8Array(createHash("sha256").update(b).digest());
const preimage = new TextEncoder().encode("bergwacht-hashlock-preimage");
const other = new TextEncoder().encode("bergwacht-hashlock-other");

test("the right preimage releases a held payment", () => {
  const { digest } = lock(preimage);
  assert.equal(digest.length, 32);
  assert.deepEqual(digest, sha256(preimage));
  assert.equal(status({ digest }), "held");
  assert.equal(status({ digest, preimage }), "released");
});

test("a wrong preimage stays held", () => {
  const { digest } = lock(preimage);
  assert.equal(status({ digest, preimage: other }), "held");
  assert.equal(status({ digest, preimage: digest }), "held");
  const tail = new Uint8Array(digest);
  tail[31] ^= 0xff;
  assert.equal(status({ digest: tail, preimage }), "held");
  const head = new Uint8Array(digest);
  head[0] ^= 0xff;
  assert.equal(status({ digest: head, preimage }), "held");
  assert.equal(status({ digest, preimage }), "released");
});

test("status stays held when no preimage is shown", () => {
  const { digest } = lock(preimage);
  assert.equal(status({ digest, preimage: undefined }), "held");
  assert.equal(status({ digest, preimage: null }), "held");
});

test("a digest that is not 32 bytes is refused", () => {
  const { digest } = lock(preimage);
  assert.throws(() => status({ digest: digest.slice(0, 31), preimage }), /32 bytes/);
  assert.throws(() => status({ digest: new Uint8Array(33), preimage }), /32 bytes/);
  assert.throws(() => status({ digest: new Uint8Array(0) }), /32 bytes/);
  assert.throws(() => status({}), /32 bytes/);
  assert.throws(() => status({ digest: Buffer.from(digest).toString("hex"), preimage }), /32 bytes/);
  const copy = new Uint8Array(64);
  copy.set(digest, 16);
  assert.equal(status({ digest: copy.subarray(16, 48), preimage }), "released");
});

test("lock stores the sha256 digest and not the preimage", () => {
  const held = lock(preimage);
  assert.equal(Object.hasOwn(held, "preimage"), false);
  const again = lock(preimage);
  assert.deepEqual(again.digest, held.digest);
  assert.notDeepEqual(lock(other).digest, held.digest);
  assert.equal(status({ digest: sha256(new Uint8Array(0)), preimage: new Uint8Array(0) }), "released");
  assert.equal(status({ digest: held.digest, preimage: new Uint8Array(0) }), "held");
});

test("the module states the chain still executed the transfer", () => {
  const src = readFileSync(new URL("../src/hashlock.mjs", import.meta.url), "utf8");
  assert.match(src, /chain still executed the transfer/);
});
