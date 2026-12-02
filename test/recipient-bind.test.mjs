import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { kemKeypairFromSeed, bytesToHex } from "@qorechain/rdk";
import { verifyRecipientsOnChain, assertRecipientsBound } from "../src/recipient-bind.mjs";

test("verifyRecipientsOnChain accepts matching registry keys", async () => {
  const kp = kemKeypairFromSeed(randomBytes(64));
  const member = "qor1auditorxxxxxxxxxxxxxxxxxxxxxx";
  const rest = {
    async getKemKey(addr) {
      assert.equal(addr, member);
      return { publicKey: kp.publicKey, registeredHeight: 1 };
    },
  };
  const r = await verifyRecipientsOnChain(rest, [{ member, encapsulationKey: kp.publicKey }]);
  assert.equal(r.ok, true);
  assert.equal(r.fingerprints.length, 1);
});

test("T8: verifyRecipientsOnChain refuses a swapped ML-KEM key", async () => {
  const on = kemKeypairFromSeed(randomBytes(64));
  const local = kemKeypairFromSeed(randomBytes(64));
  const rest = { async getKemKey() { return { publicKey: on.publicKey }; } };
  const r = await verifyRecipientsOnChain(rest, [{ member: "qor1a", encapsulationKey: local.publicKey }]);
  assert.equal(r.ok, false);
  assert.match(r.failures[0].reason, /does not match/);
  await assert.rejects(() => assertRecipientsBound(rest, [{ member: "qor1a", encapsulationKey: local.publicKey }]), /recipient binding refused/);
});

test("missing on-chain key fails", async () => {
  const kp = kemKeypairFromSeed(randomBytes(64));
  const rest = { async getKemKey() { return undefined; } };
  const r = await verifyRecipientsOnChain(rest, [{ member: "qor1b", encapsulationKey: kp.publicKey }]);
  assert.equal(r.ok, false);
  assert.match(r.failures[0].reason, /no ML-KEM/);
  assert.ok(bytesToHex(kp.publicKey).length > 0);
});
