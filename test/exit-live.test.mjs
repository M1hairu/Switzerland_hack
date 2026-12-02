// #261: the relayer and sweeper steps that run against the DEPLOYED BergwachtExitVault. The chain
// is an injected adapter (isFronted / front / exit-address balance / owed / sweep), so the
// idempotence the live run relies on is tested offline: a restarted relayer reads the vault's
// `fronted` flag first and sends nothing twice; a sweep with an empty exit address sends nothing.

import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePqcKeypair } from "@qorechain/sdk";
import { bytesToHex } from "@qorechain/rdk";
import { signExitClaim, attestationPosts } from "../src/instant-exit.mjs";
import { exitIdOf } from "../src/exit-relayer.mjs";
import { relayOnChain, sweepOnChain } from "../src/exit-live.mjs";

const vault = "0x" + "11".repeat(20);
const payout = "0x" + "44".repeat(20);
const target = { evmChainId: 9800, vault, chainId: "qorechain-diana", rollupId: "bw" };
const claim = {
  batchIndex: 4, stateRoot: "aa".repeat(32), withdrawalIndex: 1, amountUqor: 250_000n,
  exitAddress: "33".repeat(20), deadline: 2_100_000_000,
};

function setup(nSigners) {
  const kps = [generatePqcKeypair(), generatePqcKeypair()];
  const members = ["21".repeat(20), "22".repeat(20)];
  const inbox = kps.slice(0, nSigners).flatMap((kp, i) =>
    attestationPosts({ vault, member: members[i], claims: [signExitClaim(target, kp.secretKey, claim)] }).map((payload) => ({ payload })));
  const memberKeys = new Map(members.map((m, i) => [m, bytesToHex(kps[i].publicKey)]));
  return { inbox, memberKeys, quorum: members.map((m) => `0x${m}`) };
}

function fakeChain() {
  const fronted = new Set();
  const calls = [];
  return {
    calls,
    async isFronted(id) { return fronted.has(id); },
    async front(args) {
      calls.push(args);
      fronted.add(await exitIdOf(args.exit.batchIndex, args.exit.stateRoot, args.exit.withdrawalIndex));
      return { txHash: "0xfront" };
    },
  };
}

const base = (s, chain, batch) => ({
  chain, inbox: s.inbox, claim, batch, payout, quorum: s.quorum, memberKeys: s.memberKeys, threshold: 2, vault, chainId: target.chainId, rollupId: target.rollupId,
});

test("relayOnChain: a pending batch with the full quorum is fronted once; a restarted relayer sends nothing", async () => {
  const s = setup(2);
  const chain = fakeChain();
  const first = await relayOnChain(base(s, chain, { status: "BATCH_STATUS_PENDING" }));
  assert.equal(first.action, "fronted");
  assert.equal(first.txHash, "0xfront");
  assert.deepEqual(chain.calls[0].signers, [0n, 1n]);
  assert.equal(chain.calls[0].exit.payout, payout);
  const again = await relayOnChain(base(s, chain, { status: "BATCH_STATUS_PENDING" }));
  assert.equal(again.action, "already-fronted");
  assert.equal(chain.calls.length, 1, "the second pass did not send a transaction");
});

test("relayOnChain: a final batch is not fronted (the ordinary exit is open)", async () => {
  const s = setup(2);
  const chain = fakeChain();
  const r = await relayOnChain(base(s, chain, { status: "BATCH_STATUS_FINALIZED" }));
  assert.equal(r.action, "batch-final");
  assert.equal(chain.calls.length, 0);
});

test("relayOnChain: fewer signatures than the vault's threshold send nothing", async () => {
  const s = setup(1);
  const chain = fakeChain();
  const r = await relayOnChain(base(s, chain, { status: "BATCH_STATUS_PENDING" }));
  assert.equal(r.action, "no-quorum");
  assert.equal(r.have, 1);
  assert.equal(chain.calls.length, 0);
});

test("sweepOnChain: sweeps once when the exit address holds the withdrawal; an empty exit address sends nothing", async () => {
  let bal = 250_000n * 10n ** 12n;
  let owed = bal;
  let sent = 0;
  const chain = {
    async exitBalance() { return bal; },
    async owed() { return owed; },
    async sweep() { sent++; const repay = bal < owed ? bal : owed; owed -= repay; bal = 0n; return { txHash: "0xsweep" }; },
  };
  const first = await sweepOnChain({ chain, payout });
  assert.equal(first.action, "swept");
  assert.equal(first.repaidWei, 250_000n * 10n ** 12n);
  assert.equal(first.toPayoutWei, 0n);
  const second = await sweepOnChain({ chain, payout });
  assert.equal(second.action, "nothing-to-sweep");
  assert.equal(sent, 1);
});

test("sweepOnChain: more than owed — the rest goes to the payout, reported separately", async () => {
  let bal = 300n, owed = 200n;
  const chain = { async exitBalance() { return bal; }, async owed() { return owed; }, async sweep() { bal = 0n; return { txHash: "0xs" }; } };
  const r = await sweepOnChain({ chain, payout });
  assert.equal(r.repaidWei, 200n);
  assert.equal(r.toPayoutWei, 100n);
});

import { nextStep } from "../src/exit-live.mjs";

test("nextStep: the relayer's order — attest once a batch carries the withdrawal, front while pending, pay and sweep only after finality", () => {
  const s = (o) => nextStep({ inBatch: false, attested: false, fronted: false, withdrawn: false, swept: false, batchFinal: false, ...o });
  assert.equal(s({}), "wait-for-batch");
  assert.equal(s({ inBatch: true }), "attest");
  assert.equal(s({ inBatch: true, attested: true }), "front");
  assert.equal(s({ inBatch: true, attested: true, fronted: true }), "wait-for-finality");
  assert.equal(s({ inBatch: true, attested: true, fronted: true, batchFinal: true }), "pay");
  assert.equal(s({ inBatch: true, attested: true, fronted: true, batchFinal: true, withdrawn: true }), "sweep");
  assert.equal(s({ inBatch: true, attested: true, fronted: true, batchFinal: true, withdrawn: true, swept: true }), "done");
  // a batch that is already final when the relayer looks: no front (the ordinary exit), still pay and sweep
  assert.equal(s({ inBatch: true, attested: true, batchFinal: true }), "pay");
  assert.equal(s({ inBatch: true, batchFinal: true }), "pay");
});
