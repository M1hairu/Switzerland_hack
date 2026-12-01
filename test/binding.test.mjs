import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  qledgerKeypairFromSeed, kemKeypairFromSeed, signQledgerTx, encodeQledgerTx, encodeQledgerDeposit,
  executeQledger, QledgerLedger, bytesToHex,
} from "@qorechain/rdk";
import { sealInstruction, pairInstructions } from "../src/sealed.mjs";
import { encodeLink, verifyLink, replayDetailed } from "../src/replay.mjs";

const env = { chainId: "qorechain-diana", rollupId: "bergwacht-test" };
const ana = qledgerKeypairFromSeed(randomBytes(32));
const ben = qledgerKeypairFromSeed(randomBytes(32));
const W = { ana: "qor1anawallet", ben: "qor1benwallet", mallory: "qor1mallorywallet" };
const kem = kemKeypairFromSeed(randomBytes(64));
const recipients = [{ member: "qor1auditor", encapsulationKey: kem.publicKey }];
const dep = (k, amt) => ({ poster: "deposit:qor1op", payload: encodeQledgerDeposit(k.accountId, amt) });
const link = (k, wallet) => ({ poster: wallet, payload: encodeLink({ ...env, poster: wallet, ...k }) });
const pay = (nonce, amount) => encodeQledgerTx(signQledgerTx({ ...env, ...ana, nonce, to: ben.accountId, amount }));
const seal = (txBytes, ref) => sealInstruction({ ...env, txBytes, recipients, body: { ref } });

function run(entries) {
  const r = replayDetailed(env, new QledgerLedger(), entries);
  return { ...r, ...pairInstructions(entries, { executed: r.executed, links: r.links }) };
}

test("link posts: valid for the signed wallet only; a copied link fails", () => {
  const l = link(ana, W.ana);
  assert.equal(verifyLink({ ...env, poster: W.ana, payload: l.payload }), bytesToHex(ana.accountId));
  assert.equal(verifyLink({ ...env, poster: W.mallory, payload: l.payload }), undefined);
  assert.equal(verifyLink({ ...env, rollupId: "other", poster: W.ana, payload: l.payload }), undefined);
});

test("detailed replay gives exactly executeQledger's roots", () => {
  const t0 = pay(0, 500_000), t1 = pay(1, 9_999_999_999), t2 = pay(1, 100_000);
  const entries = [dep(ana, 3_000_000), link(ana, W.ana), { poster: W.ana, payload: seal(t0, "A") }, { poster: W.ana, payload: t0 },
    { poster: W.ana, payload: t1 }, { poster: W.ana, payload: t2 },
    { poster: W.ana, payload: encodeQledgerTx(signQledgerTx({ ...env, ...ana, nonce: 2, recipient: "qor1mluuy0te6j5fg56p4tfg4s645jczemqn7laxrx", amount: 200_000 })) }];
  const a = executeQledger(env, new QledgerLedger(), entries);
  const b = replayDetailed(env, new QledgerLedger(), entries);
  assert.equal(bytesToHex(b.stateRoot), bytesToHex(a.stateRoot));
  assert.equal(bytesToHex(b.withdrawalsRoot), bytesToHex(a.withdrawalsRoot));
  assert.deepEqual(b.executed, [true, false, false, true, false, true, true]);
});

test("honest pair binds", () => {
  const t0 = pay(0, 500_000);
  const r = run([dep(ana, 3_000_000), link(ana, W.ana), { poster: W.ana, payload: seal(t0, "INV-1") }, { poster: W.ana, payload: t0 }]);
  assert.equal(r.pairs.length, 1); assert.equal(r.unbound.length, 0); assert.equal(r.bareTxs.length, 0);
});

test("replay attack: Mallory re-posts Ana's paid tx with a fake instruction later → never binds", () => {
  const t0 = pay(0, 500_000);
  const r = run([dep(ana, 3_000_000), link(ana, W.ana), { poster: W.ana, payload: seal(t0, "INV-1") }, { poster: W.ana, payload: t0 },
    { poster: W.mallory, payload: seal(t0, "FAKE") }, { poster: W.mallory, payload: t0 }]);
  assert.equal(r.pairs.length, 1);
  assert.equal(r.pairs[0].poster, W.ana);
  assert.equal(r.unbound.length, 1);
  assert.match(r.unbound[0].reason, /did not execute/);
  assert.equal(r.bareTxs.length, 0, "the replayed copy moved nothing, so it is not a payment");
});

test("front-run: Mallory posts Ana's tx first with a fake instruction → her pair is refused, the payment is flagged bare", () => {
  const t0 = pay(0, 500_000);
  const r = run([dep(ana, 3_000_000), link(ana, W.ana),
    { poster: W.mallory, payload: seal(t0, "FAKE") }, { poster: W.mallory, payload: t0 },
    { poster: W.ana, payload: seal(t0, "INV-1") }, { poster: W.ana, payload: t0 }]);
  assert.equal(r.pairs.length, 0);
  assert.deepEqual(r.unbound.map((u) => u.poster).sort(), [W.ana, W.mallory].sort());
  assert.match(r.unbound.find((u) => u.poster === W.mallory).reason, /not the wallet linked/);
  assert.match(r.unbound.find((u) => u.poster === W.ana).reason, /did not execute/);
  assert.equal(r.bareTxs.length, 1, "the executed copy has no valid instruction: the watchtower reports it");
});

test("no link → instruction does not bind", () => {
  const t0 = pay(0, 500_000);
  const r = run([dep(ana, 3_000_000), { poster: W.ana, payload: seal(t0, "INV-1") }, { poster: W.ana, payload: t0 }]);
  assert.equal(r.pairs.length, 0);
  assert.match(r.unbound[0].reason, /linked/);
});

test("same L1 tx: instruction and payment in different L1 transactions do not bind", () => {
  const t0 = pay(0, 500_000);
  const entries = [dep(ana, 3_000_000), link(ana, W.ana),
    { poster: W.ana, payload: seal(t0, "INV-1"), txHash: "L1-AAA" }, { poster: W.ana, payload: t0, txHash: "L1-BBB" }];
  const r = run(entries);
  assert.equal(r.pairs.length, 0);
  assert.equal(r.unbound.length, 1);
  assert.match(r.unbound[0].reason, /another L1 transaction/);
});

test("same L1 tx: both entries in one L1 transaction bind with sameL1Tx", () => {
  const t0 = pay(0, 500_000);
  const r = run([dep(ana, 3_000_000), link(ana, W.ana),
    { poster: W.ana, payload: seal(t0, "INV-1"), txHash: "L1-AAA" }, { poster: W.ana, payload: t0, txHash: "L1-AAA" }]);
  assert.equal(r.pairs.length, 1); assert.equal(r.unbound.length, 0);
  assert.equal(r.pairs[0].sameL1Tx, true);
  assert.equal(r.pairs[0].l1Tx, "L1-AAA");
});

const base = () => { const t0 = pay(0, 500_000); return { t0, pre: [dep(ana, 3_000_000), link(ana, W.ana)] }; };

test("rule: no entry after the instruction → unbound 'no entry after it'", () => {
  const { t0, pre } = base();
  const r = run([...pre, { poster: W.ana, payload: seal(t0, "INV-1") }]);
  assert.equal(r.pairs.length, 0);
  assert.deepEqual(r.unbound.map((u) => u.reason), ["no entry after it"]);
});

test("rule: same poster — next entry from another wallet → unbound", () => {
  const { t0, pre } = base();
  const r = run([...pre, { poster: W.ana, payload: seal(t0, "INV-1") }, { poster: W.mallory, payload: t0 }]);
  assert.equal(r.pairs.length, 0);
  assert.deepEqual(r.unbound.map((u) => u.reason), ["next entry has another poster"]);
});

test("rule: next entry is not an L2 transaction → unbound", () => {
  const { t0, pre } = base();
  const r = run([...pre, { poster: W.ana, payload: seal(t0, "INV-1") }, { poster: W.ana, payload: new Uint8Array([1, 2, 3]) }]);
  assert.equal(r.pairs.length, 0);
  assert.deepEqual(r.unbound.map((u) => u.reason), ["next entry is not an L2 transaction"]);
});

test("rule: instruction names another hash than the next L2 tx → unbound", () => {
  const { t0, pre } = base();
  const other = pay(1, 700_000);
  const r = run([...pre, { poster: W.ana, payload: seal(other, "INV-1") }, { poster: W.ana, payload: t0 }]);
  assert.equal(r.pairs.length, 0);
  assert.deepEqual(r.unbound.map((u) => u.reason), ["next L2 transaction has another hash"]);
});
