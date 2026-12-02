// The replayer behind the watchtower and the withdrawals, driven offline.
//
// A fake chain stands behind `rest`: it serves the inbox posts as transactions (so the real inbox
// index, with its accumulator check, runs), the inbox accumulators, and the batch records. The
// Replayer is the real one; nothing here knows what the operator's own state would be.

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.BERGWACHT_DIR = mkdtempSync(path.join(os.tmpdir(), "bergwacht-replay-"));

const {
  qledgerKeypairFromSeed, signQledgerTx, encodeQledgerTx, encodeQledgerDeposit, executeQledger,
  qledgerWithdrawalsRoot, inboxAccumulate, inboxRangeHash, postedDataHash, EMPTY_INBOX_ACC,
  bytesToHex, bytesToBase64, hexToBech32, RestError,
} = await import("@qorechain/rdk");
const { rest, CHAIN, LOG_FILE } = await import("../src/lib.mjs");
const watchtower = await import("../src/watchtower.mjs");
const { Replayer } = watchtower;
const { rollupSolvency } = await import("../src/solvency.mjs");
const { replayDetailed, QledgerLedger } = await import("../src/replay.mjs");

const ana = qledgerKeypairFromSeed(randomBytes(32));
const ben = qledgerKeypairFromSeed(randomBytes(32));
const ADDR_A = hexToBech32("0102030405060708090a0b0c0d0e0f1011121314", "qor");
const ADDR_B = hexToBech32("a1a2a3a4a5a6a7a8a9aaabacadaeafb0b1b2b3b4", "qor");
const FINAL = "BATCH_STATUS_FINALIZED", PENDING = "BATCH_STATUS_PENDING", REJECTED = "BATCH_STATUS_REJECTED";

let n = 0;
const freshId = () => `replay-test-${++n}`;

// ---- L2 posts, signed the way the code signs them
const dep = (k, amt) => ({ poster: "deposit:qor1op", payload: encodeQledgerDeposit(k.accountId, amt), account: k.accountId, amount: amt });
const post = (payload) => ({ poster: "qor1poster", payload });
const sign = (env, k, fields) => encodeQledgerTx(signQledgerTx({ ...env, ...k, ...fields }));
const pay = (env, nonce, amount) => post(sign(env, ana, { nonce, to: ben.accountId, amount }));
const exit = (env, nonce, amount, recipient) => post(sign(env, ana, { nonce, recipient, amount }));

// ---- the fake chain
const hex = (u8) => bytesToHex(u8);
class FakeChain {
  constructor(id, entries) {
    this.id = id;
    this.env = { chainId: CHAIN, rollupId: id };
    this.entries = entries.map((e, i) => ({ ...e, seq: i + 1, height: BigInt((i + 1) * 10) }));
    this.accs = [EMPTY_INBOX_ACC];
    for (const e of this.entries) {
      this.accs.push(inboxAccumulate({ ...this.env, prevAcc: this.accs.at(-1), sequence: e.seq, height: e.height, poster: e.poster, dataHash: postedDataHash(e.payload) }));
    }
    this.batches = [];
  }

  /** Honest roots of the range (from, to] on `parent`; returns the batch record and the ledger after it. */
  batch({ index, from, to, parent, status, submittedAt, tamper = {} }) {
    const next = parent.clone();
    const r = executeQledger(this.env, next, this.entries.slice(from, to));
    const dataHash = inboxRangeHash({ ...this.env, from, to, accFrom: this.accs[from], accTo: this.accs[to] });
    const flip = (u8) => { const c = Uint8Array.from(u8); c[0] ^= 1; return c; };
    const b = {
      batchIndex: index, inboxStart: from, inboxEnd: to, status, submittedAt, txCount: to - from,
      prevStateRoot: hex(parent.root()), dataHash: hex(dataHash), withdrawalsRootReduced: false,
      stateRoot: hex(tamper.state ? flip(r.stateRoot) : r.stateRoot),
      withdrawalsRoot: hex(tamper.withdrawals ? flip(r.withdrawalsRoot) : r.withdrawalsRoot),
    };
    // one record per index: a resubmission replaces the rejected record, as on the chain
    this.batches = this.batches.filter((x) => x.batchIndex !== index);
    this.batches.push(b);
    return { b, ledger: next, result: r };
  }

  install() {
    const chain = this;
    const tx = (type, attributes, extra = {}, height) => ({ height: String(height), events: [{ type, attributes: Object.entries(attributes).map(([key, value]) => ({ key, value })) }], ...extra });
    rest.searchTxs = async (q) => {
      if (!q.includes(`'${chain.id}'`)) return [];
      if (q.startsWith("rdk_data_posted")) {
        return chain.entries.filter((e) => !e.poster.startsWith("deposit:")).map((e) => tx("rdk_data_posted",
          { rollup_id: chain.id, sequence: String(e.seq), data_hash: hex(postedDataHash(e.payload)), poster: e.poster },
          { tx: { body: { messages: [{ "@type": "/qorechain.rdk.v1.MsgPostRollupData", poster: e.poster, data: bytesToBase64(e.payload) }] } } }, e.height));
      }
      return chain.entries.filter((e) => e.poster.startsWith("deposit:")).map((e) => {
        return tx("rdk_rollup_deposit", { rollup_id: chain.id, sequence: String(e.seq), amount: `${e.amount}uqor`, account: hex(e.account), depositor: e.poster.slice("deposit:".length) }, {}, e.height);
      });
    };
    rest.getPostedData = async (id, seq) => ({ inboxAcc: hex(chain.accs[Number(seq)]) });
    rest.getInbox = async () => ({ headSequence: chain.entries.length, headAcc: hex(chain.accs.at(-1)) });
    // the chain's listing leaves rejected batches out; getBatch returns the latest record of an index
    rest.listBatches = async () => chain.batches.filter((b) => b.status !== REJECTED);
    rest.getBatch = async (id, i) => {
      const b = chain.batches.find((x) => x.batchIndex === i);
      if (!b) throw new RestError("not found", 404);
      return b;
    };
    return this;
  }
}

const key = (b) => `${b.batchIndex}@${b.submittedAt}`;
const rootOf = (ledger) => hex(ledger.root());

test("the deposit event decoding of the fake chain matches the codec (fixture sanity)", async () => {
  const id = freshId();
  const env = { chainId: CHAIN, rollupId: id };
  const c = new FakeChain(id, [dep(ana, 3_000_000), pay(env, 0, 1)]).install();
  const { b } = c.batch({ index: 0, from: 0, to: 2, parent: new QledgerLedger(), status: FINAL, submittedAt: 1 });
  const tip = await new Replayer(id).sync();
  assert.equal(tip.ledger.get(ana.accountId).balance, 2_999_999n);
  assert.equal(rootOf(tip.ledger), b.stateRoot);
});

// ---------------------------------------------------------------- honest
test("honest batches: replayed roots equal the posted roots and every batch is verified", async () => {
  const id = freshId();
  const env = { chainId: CHAIN, rollupId: id };
  const c = new FakeChain(id, [dep(ana, 3_000_000), pay(env, 0, 500_000), pay(env, 1, 200_000), pay(env, 2, 100_000)]).install();
  const b0 = c.batch({ index: 0, from: 0, to: 2, parent: new QledgerLedger(), status: FINAL, submittedAt: 10 });
  const b1 = c.batch({ index: 1, from: 2, to: 4, parent: b0.ledger, status: PENDING, submittedAt: 20 });

  const seen = [];
  const rp = new Replayer(id);
  const tip = await rp.sync({ onBatch: (b, v, fresh) => seen.push([b.batchIndex, v.valid, fresh]) });

  for (const b of [b0.b, b1.b]) {
    const v = rp.verdicts.get(key(b));
    assert.equal(v.valid, true, `batch ${b.batchIndex} verified`);
    assert.equal(v.honestRoot, b.stateRoot, "the replayed root is the posted root");
  }
  assert.deepEqual(seen, [[0, true, true], [1, true, true]]);
  assert.equal(rootOf(tip.ledger), b1.b.stateRoot, "the tip is the last batch's root");
  assert.equal(tip.ledger.get(ana.accountId).balance, 3_000_000n - 800_000n);
  assert.equal(tip.ledger.get(ben.accountId).balance, 800_000n);
  assert.equal(tip.ledger.get(ana.accountId).nonce, 3n);
  assert.equal(tip.inboxEnd, 4);
  assert.deepEqual(tip.pending, [1], "only the batch inside its window is pending");
  assert.equal(tip.standingFraud, false);
  // a second sync sees the same batches and says nothing new
  const again = [];
  await rp.sync({ onBatch: (b) => again.push(b.batchIndex) });
  assert.deepEqual(again, []);
});

test("restart resumes after the saved final batch, including a pending batch at the same height", async () => {
  const id = freshId();
  const env = { chainId: CHAIN, rollupId: id };
  const c = new FakeChain(id, [dep(ana, 3_000_000), exit(env, 0, 500_000, ADDR_A), exit(env, 1, 200_000, ADDR_B)]).install();
  const b0 = c.batch({ index: 0, from: 0, to: 2, parent: new QledgerLedger(), status: FINAL, submittedAt: 30 });
  const b1 = c.batch({ index: 1, from: 2, to: 3, parent: b0.ledger, status: PENDING, submittedAt: 30 });
  const original = new Replayer(id);
  await original.sync();
  const checkpoint = JSON.parse(readFileSync(original.file, "utf8"));
  assert.equal(checkpoint.batchIndex, 0);
  assert.equal(checkpoint.inboxEnd, 2);
  assert.deepEqual(checkpoint.withdrawals, { 0: [{ index: "0", recipient: ADDR_A, amount: "500000" }] });

  const resumed = new Replayer(id);
  const seen = [];
  const tip = await resumed.sync({ onBatch: (b) => seen.push(b.batchIndex) });
  assert.deepEqual(seen, [1]);
  assert.equal(tip.inboxEnd, 3);
  assert.equal(rootOf(tip.ledger), b1.b.stateRoot);
  assert.deepEqual(tip.withdrawals[1], [{ index: "1", recipient: ADDR_B, amount: "200000" }]);
  assert.equal(resumed.verdicts.has(key(b0.b)), false, "the final batch is not replayed again");

  // A checkpoint written by the previous version can contain pending withdrawals.
  writeFileSync(original.file, JSON.stringify({ ...checkpoint, withdrawals: tip.withdrawals }));
  assert.deepEqual(new Replayer(id).final.withdrawals, checkpoint.withdrawals);
});

const alertsFor = (id) => {
  const file = LOG_FILE();
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").trim().split("\n").map(JSON.parse).filter((event) => event.rollup === id);
};

test("watchtower alerts once when the oldest unbatched post reaches the delay limit", async () => {
  const id = freshId();
  const c = new FakeChain(id, [dep(ana, 3_000_000), dep(ana, 1), dep(ana, 1)]).install();
  let height = 129;
  let head = 1;
  let consumed = 0;
  rest.getLatestHeight = async () => height;
  rest.getInbox = async () => ({ headSequence: head, consumedSequence: consumed });
  const alerts = watchtower.watchAlerts(id);
  const rp = new Replayer(id);
  const staleTip = await rp.sync();
  assert.equal((await alerts.delay(staleTip, 120)).alert, false);

  c.batch({ index: 0, from: 0, to: 1, parent: new QledgerLedger(), status: PENDING, submittedAt: 130 });
  height = 130;
  consumed = 1;
  const moved = await alerts.delay(staleTip, 120);
  assert.deepEqual([moved.alert, moved.takeOver], [false, false], "the chain batched the post after replay");

  const tip = await rp.sync();
  head = 2;
  height = 140;
  assert.equal((await alerts.delay(tip, 120)).alert, true);
  height++;
  head++;
  assert.equal((await alerts.delay(tip, 120)).alert, false);
  assert.deepEqual(alertsFor(id).map(({ kind, firstSequence, waitedBlocks }) => [kind, firstSequence, waitedBlocks]), [
    ["batch-delay", 2, 120],
  ]);
});

test("watchtower alerts once for a withdrawals-root mismatch even when the state root matches", async () => {
  const id = freshId();
  const env = { chainId: CHAIN, rollupId: id };
  const c = new FakeChain(id, [dep(ana, 3_000_000), exit(env, 0, 500_000, ADDR_A)]).install();
  c.batch({ index: 0, from: 0, to: 2, parent: new QledgerLedger(), status: PENDING, submittedAt: 20, tamper: { withdrawals: true } });
  const rp = new Replayer(id);
  const alerts = watchtower.watchAlerts(id);
  await rp.sync({ onBatch: alerts.roots });
  await rp.sync({ onBatch: alerts.roots });
  assert.deepEqual(alertsFor(id).map(({ kind, index, stateMismatch, withdrawalsMismatch }) =>
    [kind, index, stateMismatch, withdrawalsMismatch]), [["fraud-detected", 0, false, true]]);
});

test("watchtower alerts once for a confirmed reserve deficit until recovery", async () => {
  const id = freshId();
  new FakeChain(id, [dep(ana, 3_000_000)]).install();
  const rp = new Replayer(id);
  const alerts = watchtower.watchAlerts(id);
  const check = async (...pools) => {
    rest.get = async () => ({ rollup: { deposit_pool: pools.shift() } });
    return alerts.reserve(await rollupSolvency(rest, rp, id, async () => new Set(), { wait: async () => {} }));
  };
  assert.equal(await check("2999999", "3000000"), false, "the second reading cancels a temporary shortage");
  assert.equal(await check("2999999", "2999999"), true);
  assert.equal(await check(undefined), false, "missing data is not a confirmed recovery");
  assert.equal(await check("2999998", "2999998"), false, "a changing amount is still the same deficit");
  assert.equal(await check("3000000"), false);
  assert.equal(await check("2999998", "2999998"), true, "a new deficit after recovery is reported");
  assert.deepEqual(alertsFor(id).map(({ kind, escrow, liabilities }) => [kind, escrow, liabilities]), [
    ["solvency-breach", "2999999", "3000000"],
    ["solvency-breach", "2999998", "3000000"],
  ]);
});

// ---------------------------------------------------------------- fraud
test("T1: a wrong state root is flagged with the honest root and a proof that checks", async () => {
  const id = freshId();
  const env = { chainId: CHAIN, rollupId: id };
  const c = new FakeChain(id, [dep(ana, 3_000_000), pay(env, 0, 500_000), pay(env, 1, 200_000)]).install();
  const b0 = c.batch({ index: 0, from: 0, to: 2, parent: new QledgerLedger(), status: FINAL, submittedAt: 10 });
  const b1 = c.batch({ index: 1, from: 2, to: 3, parent: b0.ledger, status: PENDING, submittedAt: 20, tamper: { state: true } });
  const honestRoot = rootOf(c.batch({ index: 9, from: 2, to: 3, parent: b0.ledger, status: PENDING, submittedAt: 99 }).ledger);
  c.batches.pop(); // that was only a way to compute the honest root

  const rp = new Replayer(id);
  const reported = [];
  const tip = await rp.sync({ onBatch: (b, v) => reported.push({ b, v }) });
  const { b: flagged, v } = reported.find((x) => x.v.valid === false);
  assert.equal(flagged.batchIndex, 1, "the replayer names the batch");
  assert.equal(v.valid, false);
  assert.equal(v.stateOk, false);
  assert.equal(v.withdrawalsOk, true);
  assert.equal(v.honestRoot, honestRoot, "expected root");
  const claimedRoot = honestRoot.replace(/^../, (h) => (parseInt(h, 16) ^ 1).toString(16).padStart(2, "0"));
  assert.equal(flagged.stateRoot, claimedRoot, "claimed root, as the replayer read it from the chain");
  assert.ok(v.proof?.length > 0, "a proof is built");
  assert.equal(v.proofChecks, true, "the proof is verified locally before anything is sent");
  assert.equal(v.entries.length, 1);
  assert.equal(rp.verdicts.get(key(b0.b)).valid, true, "the honest batch before it is fine");
  assert.equal(rootOf(tip.ledger), rootOf(b0.ledger), "a fraudulent batch is never applied");
  assert.equal(tip.inboxEnd, 2);
  assert.equal(tip.standingFraud, true);
  assert.deepEqual(tip.pending, []);
});

test("fraud: a later final batch is judged on the honest state and is not saved as final past the fraud", async () => {
  const id = freshId();
  const env = { chainId: CHAIN, rollupId: id };
  const c = new FakeChain(id, [dep(ana, 3_000_000), pay(env, 0, 500_000), pay(env, 1, 200_000), dep(ben, 40)]).install();
  const b0 = c.batch({ index: 0, from: 0, to: 2, parent: new QledgerLedger(), status: FINAL, submittedAt: 10 });
  c.batch({ index: 1, from: 2, to: 3, parent: b0.ledger, status: PENDING, submittedAt: 20, tamper: { state: true } });
  // the next batch is right about its own range, on the state without the fraudulent one
  const b2 = c.batch({ index: 2, from: 3, to: 4, parent: b0.ledger, status: FINAL, submittedAt: 30 });
  const rp = new Replayer(id);
  const tip = await rp.sync();
  assert.equal(rp.verdicts.get(key(b2.b)).valid, true);
  assert.equal(rp.final.batchIndex, 0, "the saved final state stops before the fraudulent batch");
  assert.equal(rp.final.inboxEnd, 2);
  assert.equal(tip.standingFraud, true);
});

test("fraud: a wrong withdrawals root is flagged too, state root alone being right", async () => {
  const id = freshId();
  const env = { chainId: CHAIN, rollupId: id };
  const c = new FakeChain(id, [dep(ana, 3_000_000), exit(env, 0, 400_000, ADDR_A)]).install();
  const b0 = c.batch({ index: 0, from: 0, to: 2, parent: new QledgerLedger(), status: PENDING, submittedAt: 10, tamper: { withdrawals: true } });
  const rp = new Replayer(id);
  const tip = await rp.sync();
  const v = rp.verdicts.get(key(b0.b));
  assert.equal(v.valid, false);
  assert.equal(v.stateOk, true);
  assert.equal(v.withdrawalsOk, false);
  assert.equal(v.proofChecks, true);
  assert.deepEqual(tip.withdrawals, {}, "no withdrawal is taken from a fraudulent batch");
  assert.equal(tip.standingFraud, true);
});

test("fraud: a batch the replay accepts is not flagged just because an earlier one was (no false alarm on the honest chain)", async () => {
  const id = freshId();
  const env = { chainId: CHAIN, rollupId: id };
  const c = new FakeChain(id, [dep(ana, 3_000_000), pay(env, 0, 500_000)]).install();
  c.batch({ index: 0, from: 0, to: 2, parent: new QledgerLedger(), status: PENDING, submittedAt: 10 });
  const rp = new Replayer(id);
  const tip = await rp.sync();
  assert.equal(tip.standingFraud, false);
});

// ---------------------------------------------------------------- rejected, then resubmitted
// Observed on the testnet (bergwacht-1): batch 1 was rejected (rdk_fraud_upheld batch_index=1, height 11106571)
// and resubmitted under the SAME index 1 (batch_submitted batch_index=1, inbox 10-14, height 11108136);
// batch 5 likewise (11110165 -> 11110542). The listing has no gaps, and getBatch(1) afterwards returns the
// resubmission: the rejected record can no longer be read. So the rejection is only ever seen while it is
// the newest batch (found by probing past the last listed index), and the next sync meets the same
// index again with a new submittedAt.
const cases = [
  { name: "rejected for wrong roots, resubmitted correctly", rejected: { state: true }, resub: {} },
  { name: "rejected for wrong roots, resubmitted with wrong roots again", rejected: { state: true }, resub: { state: true } },
  { name: "rejected although its roots match, resubmitted correctly", rejected: {}, resub: {} },
];
for (const { name, rejected, resub } of cases) {
  test(`rejected, then the same index resubmitted over the same inbox range (${name}): the replay follows the chain`, async () => {
    const id = freshId();
    const env = { chainId: CHAIN, rollupId: id };
    const c = new FakeChain(id, [dep(ana, 3_000_000), pay(env, 0, 500_000), exit(env, 1, 300_000, ADDR_A), pay(env, 2, 100_000)]).install();
    const b0 = c.batch({ index: 0, from: 0, to: 2, parent: new QledgerLedger(), status: FINAL, submittedAt: 10 });
    const bad = c.batch({ index: 1, from: 2, to: 4, parent: b0.ledger, status: REJECTED, submittedAt: 20, tamper: rejected });

    const rp = new Replayer(id);
    const events = [];
    const onBatch = (b, v) => events.push([b.batchIndex, b.submittedAt, Boolean(v.rejected)]);

    // sync 1: the rejected batch is the newest one; the listing leaves it out, the probe finds it
    let tip = await rp.sync({ onBatch });
    assert.deepEqual(events, [[0, 10, false], [1, 20, true]], "the rejected batch is reported, not applied");
    assert.equal(rp.verdicts.get(key(bad.b)).rejected, true);
    assert.equal(rp.verdicts.get(key(bad.b)).valid, !rejected.state, "the log says whether our replay agrees with the chain's verdict");
    assert.equal(rootOf(tip.ledger), rootOf(b0.ledger), "nothing of it is applied");
    assert.equal(tip.inboxEnd, 2);
    assert.deepEqual(tip.withdrawals, {});
    assert.equal(tip.standingFraud, false, "a rejected batch is not standing");

    // sync 2: index 1 again, new submittedAt, same inbox range
    const again = c.batch({ index: 1, from: 2, to: 4, parent: b0.ledger, status: PENDING, submittedAt: 30, tamper: resub });
    events.length = 0;
    tip = await rp.sync({ onBatch });
    assert.deepEqual(events, [[1, 30, false]], "the resubmission is a new batch with its own verdict");
    assert.equal(rp.verdicts.get(key(bad.b)).rejected, true, "the earlier verdict stays a rejection");
    const v = rp.verdicts.get(key(again.b));
    if (!resub.state) {
      assert.equal(v.valid, true);
      assert.equal(rootOf(tip.ledger), again.b.stateRoot, "the tip is the resubmitted batch's state");
      assert.equal(tip.ledger.get(ana.accountId).balance, 3_000_000n - 500_000n - 300_000n - 100_000n, "each post took effect once");
      assert.equal(tip.ledger.get(ana.accountId).nonce, 3n);
      assert.equal(tip.inboxEnd, 4);
      assert.deepEqual(tip.pending, [1]);
      assert.deepEqual(tip.withdrawals, { 1: [{ index: "0", recipient: ADDR_A, amount: "300000" }] }, "the withdrawal comes from the resubmission only");
      assert.equal(tip.standingFraud, false);
    } else {
      assert.equal(v.valid, false);
      assert.equal(v.proofChecks, true);
      assert.equal(rootOf(tip.ledger), rootOf(b0.ledger), "a wrong resubmission is not applied either");
      assert.equal(tip.inboxEnd, 2);
      assert.deepEqual(tip.withdrawals, {});
      assert.equal(tip.standingFraud, true, "and it is standing, so it must be challenged");
    }
  });
}

test("rejected, resubmitted with wrong roots, rejected again under the same index: the second rejection is reported", async () => {
  const id = freshId();
  const env = { chainId: CHAIN, rollupId: id };
  const c = new FakeChain(id, [dep(ana, 3_000_000), pay(env, 0, 500_000), pay(env, 1, 100_000)]).install();
  const b0 = c.batch({ index: 0, from: 0, to: 2, parent: new QledgerLedger(), status: FINAL, submittedAt: 10 });
  c.batch({ index: 1, from: 2, to: 3, parent: b0.ledger, status: REJECTED, submittedAt: 20, tamper: { state: true } });
  const rp = new Replayer(id);
  const events = [];
  const onBatch = (b, v) => events.push([b.batchIndex, b.submittedAt, Boolean(v.rejected)]);
  await rp.sync({ onBatch });
  c.batch({ index: 1, from: 2, to: 3, parent: b0.ledger, status: PENDING, submittedAt: 30, tamper: { state: true } });
  await rp.sync({ onBatch });
  c.batch({ index: 1, from: 2, to: 3, parent: b0.ledger, status: REJECTED, submittedAt: 30, tamper: { state: true } });
  events.length = 0;
  const tip = await rp.sync({ onBatch });
  assert.deepEqual(events, [[1, 30, true]], "1@30 is now rejected, and said so");
  assert.equal(tip.standingFraud, false);
  assert.equal(rootOf(tip.ledger), rootOf(b0.ledger));
});

test("a batch rejected before the replayer ever saw it is still found and skipped", async () => {
  const id = freshId();
  const env = { chainId: CHAIN, rollupId: id };
  const c = new FakeChain(id, [dep(ana, 3_000_000), pay(env, 0, 500_000)]).install();
  c.batch({ index: 0, from: 0, to: 2, parent: new QledgerLedger(), status: REJECTED, submittedAt: 10, tamper: { state: true } });
  const tip = await new Replayer(id).sync();
  assert.equal(tip.inboxEnd, 0, "nothing was applied");
  assert.equal(tip.ledger.get(ana.accountId).balance, 0n);
  assert.equal(tip.standingFraud, false);
});

// ---------------------------------------------------------------- withdrawals
test("withdrawals: indices and amounts are rebuilt from the replay, across batches, with no operator state", async () => {
  const id = freshId();
  const env = { chainId: CHAIN, rollupId: id };
  const entries = [
    dep(ana, 5_000_000),
    exit(env, 0, 1_000_000, ADDR_A), // index 0
    exit(env, 1, 99_000_000, ADDR_B), // more than the balance: no effect, no index
    exit(env, 1, 250_000, ADDR_B), // index 1
    pay(env, 2, 10),
    exit(env, 3, 750_000, ADDR_A), // index 2, in the next batch
  ];
  const c = new FakeChain(id, entries).install();
  const b0 = c.batch({ index: 0, from: 0, to: 4, parent: new QledgerLedger(), status: FINAL, submittedAt: 10 });
  const b1 = c.batch({ index: 1, from: 4, to: 6, parent: b0.ledger, status: FINAL, submittedAt: 20 });

  const rp = new Replayer(id);
  const tip = await rp.sync();
  assert.deepEqual(tip.withdrawals, {
    0: [{ index: "0", recipient: ADDR_A, amount: "1000000" }, { index: "1", recipient: ADDR_B, amount: "250000" }],
    1: [{ index: "2", recipient: ADDR_A, amount: "750000" }],
  });
  // the rebuilt list is what the batch commits to: its root is the posted withdrawals root
  const asW = (l) => l.map((w) => ({ index: BigInt(w.index), recipient: w.recipient, amount: BigInt(w.amount) }));
  assert.equal(hex(qledgerWithdrawalsRoot(CHAIN, id, asW(tip.withdrawals[0]))), b0.b.withdrawalsRoot);
  assert.equal(hex(qledgerWithdrawalsRoot(CHAIN, id, asW(tip.withdrawals[1]))), b1.b.withdrawalsRoot);

  // a brand new process: the saved replay file is gone, so the list is rebuilt from the chain alone
  rmSync(rp.file);
  const fresh = new Replayer(id);
  assert.equal(fresh.final.batchIndex, undefined, "no saved state");
  assert.deepEqual((await fresh.sync()).withdrawals, tip.withdrawals);
});

test("withdrawals of a batch still inside its window are listed, tagged by batch, so the CLI can wait for the window", async () => {
  const id = freshId();
  const env = { chainId: CHAIN, rollupId: id };
  const c = new FakeChain(id, [dep(ana, 5_000_000), exit(env, 0, 1_000_000, ADDR_A)]).install();
  c.batch({ index: 0, from: 0, to: 2, parent: new QledgerLedger(), status: PENDING, submittedAt: 10 });
  const rp = new Replayer(id);
  const tip = await rp.sync();
  assert.deepEqual(tip.withdrawals, { 0: [{ index: "0", recipient: ADDR_A, amount: "1000000" }] });
  assert.equal(rp.final.batchIndex, undefined, "nothing is saved as final yet");
});

test("replayDetailed: which post took effect, and which withdrawal index each created", () => {
  const env = { chainId: CHAIN, rollupId: "detail" };
  const entries = [
    dep(ana, 5_000_000),
    exit(env, 0, 1_000_000, ADDR_A),
    pay(env, 0, 5), // wrong nonce: replayed
    exit(env, 1, 99_000_000, ADDR_B), // too much
    exit(env, 1, 250_000, ADDR_B),
    pay(env, 2, 7),
  ];
  const r = replayDetailed(env, new QledgerLedger(), entries);
  assert.deepEqual(r.executed, [true, true, false, false, true, true]);
  assert.deepEqual(r.withdrawalOf, [undefined, "0", undefined, undefined, "1", undefined]);
  assert.deepEqual(r.withdrawals.map((w) => [w.index, w.recipient, w.amount]), [[0n, ADDR_A, 1_000_000n], [1n, ADDR_B, 250_000n]]);
  const want = executeQledger(env, new QledgerLedger(), entries);
  assert.equal(hex(r.stateRoot), hex(want.stateRoot));
  assert.equal(hex(r.withdrawalsRoot), hex(want.withdrawalsRoot));
});

// ---------------------------------------------------------------- commit check (#262)
test("commitCheck: the replayer recomputes the inbox range hash; a wrong committed dataHash is reported", async () => {
  const id = freshId();
  const env = { chainId: CHAIN, rollupId: id };
  const c = new FakeChain(id, [dep(ana, 3_000_000), pay(env, 0, 500_000), pay(env, 1, 200_000)]).install();
  const b0 = c.batch({ index: 0, from: 0, to: 2, parent: new QledgerLedger(), status: FINAL, submittedAt: 10 });
  const b1 = c.batch({ index: 1, from: 2, to: 3, parent: b0.ledger, status: FINAL, submittedAt: 20 });
  b1.b.dataHash = "ab".repeat(32); // honest state root, wrong committed range hash
  const rp = new Replayer(id, { resume: false, commitCheck: true, prepareProofs: false });
  await rp.sync();
  const v0 = rp.verdicts.get(key(b0.b)), v1 = rp.verdicts.get(key(b1.b));
  assert.equal(v0.valid, true);
  assert.equal(v0.commit.replayedDataHash, v0.commit.dataHash);
  assert.equal(v1.valid, true, "the state root is right");
  assert.notEqual(v1.commit.replayedDataHash, v1.commit.dataHash, "the committed range hash is not");
  const { coverRollup } = await import("../src/net-coverage.mjs");
  const based = { listBatches: (x) => rest.listBatches(x), getInbox: async (x) => ({ ...(await rest.getInbox(x)), sequencing: "based" }) };
  const r = await coverRollup({ rollupId: id, executionVm: "qledger-v1" }, { rest: based, newReplayer: () => new Replayer(id, { resume: false, commitCheck: true, prepareProofs: false }) });
  assert.deepEqual(r.batches.map((b) => b.state), ["reproduced", "divergent"]);
  // without commitCheck no batch can be reproduced
  const plain = await coverRollup({ rollupId: id, executionVm: "qledger-v1" }, { rest: based, newReplayer: () => new Replayer(id, { resume: false, prepareProofs: false }) });
  assert.ok(plain.batches.every((b) => b.state === "unchecked" || b.state === "divergent"));
});

test("coverage: a matching state root with a wrong withdrawals root is divergent, never reproduced", async () => {
  const id = freshId();
  const env = { chainId: CHAIN, rollupId: id };
  const c = new FakeChain(id, [dep(ana, 3_000_000), exit(env, 0, 100_000, ADDR_A)]).install();
  c.batch({ index: 0, from: 0, to: 2, parent: new QledgerLedger(), status: FINAL, submittedAt: 10, tamper: { withdrawals: true } });
  const { coverRollup } = await import("../src/net-coverage.mjs");
  const based = { listBatches: (x) => rest.listBatches(x), getInbox: async (x) => ({ ...(await rest.getInbox(x)), sequencing: "based" }) };
  const r = await coverRollup({ rollupId: id, executionVm: "qledger-v1" }, { rest: based, newReplayer: () => new Replayer(id, { resume: false, commitCheck: true, prepareProofs: false }) });
  assert.deepEqual(r.batches.map((b) => b.state), ["divergent"]);
});
