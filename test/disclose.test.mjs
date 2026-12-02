import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { qledgerKeypairFromSeed, kemKeypairFromSeed, signQledgerTx, encodeQledgerTx } from "@qorechain/rdk";
import { sealInstruction } from "../src/sealed.mjs";
import { makeTicket, checkTicket } from "../src/disclose.mjs";

const env = { chainId: "qorechain-diana", rollupId: "bergwacht-test" };
const ana = qledgerKeypairFromSeed(randomBytes(32));
const ben = qledgerKeypairFromSeed(randomBytes(32));
const aud = kemKeypairFromSeed(randomBytes(64));
const other = kemKeypairFromSeed(randomBytes(64));
const recipients = [{ member: "qor1auditor", encapsulationKey: aud.publicKey }, { member: "qor1other", encapsulationKey: other.publicKey }];
const mk = (nonce, ref) => {
  const txBytes = encodeQledgerTx(signQledgerTx({ ...env, ...ana, nonce, to: ben.accountId, amount: 750_000 }));
  const sealed = sealInstruction({ ...env, txBytes, recipients, body: { ref } });
  return { sealed: { poster: "qor1ana", payload: sealed }, tx: { poster: "qor1ana", payload: txBytes } };
};

test("T13: a ticket opens exactly its payment, checked against the post", () => {
  const p = mk(0, "INV-2026-0042");
  const t = makeTicket({ ...env, seq: 7, payload: p.sealed.payload, member: "qor1auditor", decapsulationKey: aud.secretKey, issuer: "qor1auditor" });
  const r = checkTicket(t, p.sealed, p.tx);
  assert.equal(r.valid, true, JSON.stringify(r.checks));
  assert.equal(r.body.ref, "INV-2026-0042");
});

test("the same ticket does not open another payment", () => {
  const p1 = mk(0, "A"), p2 = mk(1, "B");
  const t = makeTicket({ ...env, seq: 7, payload: p1.sealed.payload, member: "qor1auditor", decapsulationKey: aud.secretKey, issuer: "x" });
  const r = checkTicket({ ...t, postSha256: t.postSha256 }, p2.sealed, p2.tx);
  assert.equal(r.valid, false);
  assert.equal(r.checks.keyMatchesCommitment, false);
});

test("a wrong key is refused; a non-recipient cannot issue", () => {
  const p = mk(0, "A");
  const t = makeTicket({ ...env, seq: 7, payload: p.sealed.payload, member: "qor1auditor", decapsulationKey: aud.secretKey, issuer: "x" });
  const bad = { ...t, contentKey: "00".repeat(32) };
  assert.equal(checkTicket(bad, p.sealed, p.tx).valid, false);
  const eve = kemKeypairFromSeed(randomBytes(64));
  assert.throws(() => makeTicket({ ...env, seq: 7, payload: p.sealed.payload, member: "qor1auditor", decapsulationKey: eve.secretKey, issuer: "x" }));
});

test("a ticket for a post that was swapped on its way fails the on-chain match", () => {
  const p = mk(0, "A");
  const t = makeTicket({ ...env, seq: 7, payload: p.sealed.payload, member: "qor1other", decapsulationKey: other.secretKey, issuer: "x" });
  const tampered = { ...p.sealed, payload: p.sealed.payload.slice() };
  tampered.payload[tampered.payload.length - 3] ^= 1;
  const r = checkTicket(t, tampered, p.tx);
  assert.equal(r.valid, false);
});
