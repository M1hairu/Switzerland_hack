import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePqcKeypair } from "@qorechain/sdk";
import { bytesToHex } from "@qorechain/rdk";
import { signExitClaim, encodeAttestation, attestationPosts } from "../src/instant-exit.mjs";
import {
  collectExitQuorum, buildFrontArgs, assertNotAlreadyFronted, exitIdOf, signerIndices,
} from "../src/exit-relayer.mjs";

test("collectExitQuorum + AlreadyFronted gate", async () => {
  const kp = generatePqcKeypair();
  const vault = "0x" + "11".repeat(20);
  const member = "22".repeat(20);
  const claim = {
    batchIndex: 4,
    stateRoot: "aa".repeat(32),
    withdrawalIndex: 1,
    amountUqor: 250_000n,
    exitAddress: "33".repeat(20),
    deadline: 2_100_000_000,
  };
  const target = { evmChainId: 9800, vault, chainId: "qorechain-diana", rollupId: "bw" };
  const signed = signExitClaim(target, kp.secretKey, claim);
  const posts = attestationPosts({ vault, member, claims: [signed] });
  const entries = posts.map((payload) => ({ payload }));
  const collected = collectExitQuorum(entries, {
    vault, claim, chainId: target.chainId, rollupId: target.rollupId,
    memberKeys: new Map([[member, bytesToHex(kp.publicKey)]]),
  });
  assert.equal(collected.signers.length, 1);
  const quorum = [`0x${member}`];
  const { exit, signers, sigs } = buildFrontArgs(quorum, collected, "0x" + "44".repeat(20));
  assert.equal(signers.length, 1);
  assert.equal(sigs[0].length, 4627);
  assert.equal(exit.withdrawalIndex, 1n);

  const id = await exitIdOf(claim.batchIndex, claim.stateRoot, claim.withdrawalIndex);
  const seen = new Set();
  assertNotAlreadyFronted(seen, id);
  assert.throws(() => assertNotAlreadyFronted(seen, id), (e) => e.code === "AlreadyFronted");
  assert.deepEqual(signerIndices(quorum, collected.signers).signers, [0n]);
});

// #215: an offline mirror of BergwachtExitVault.front / sweep / settle, so the instant-exit cycle
// can be run end to end without a chain. Error codes are the contract's custom errors.
import { ExitVaultMirror } from "../src/exit-relayer.mjs";
import { computeExitAddress, WEI_PER_UQOR } from "../src/exit-vault.mjs";

async function mirrorFixture({ reserveWei = 10n ** 18n, threshold = 2 } = {}) {
  const kps = [generatePqcKeypair(), generatePqcKeypair()];
  const members = ["0x" + "a1".repeat(20), "0x" + "b2".repeat(20)];
  const vault = "0x" + "11".repeat(20);
  const payout = "0x" + "44".repeat(20);
  const initCodeHash = "0x" + "55".repeat(32);
  const target = { evmChainId: 9800, vault, chainId: "qorechain-diana", rollupId: "bw" };
  const exitAddress = (await computeExitAddress(vault, payout, initCodeHash)).slice(2).toLowerCase();
  const claim = { batchIndex: 3, stateRoot: "cd".repeat(32), withdrawalIndex: 0, amountUqor: 400_000n, exitAddress, deadline: 2_000_000_000 };
  const memberKeys = new Map(members.map((m, i) => [m.slice(2), bytesToHex(kps[i].publicKey)]));
  const mirror = new ExitVaultMirror({ address: vault, members, memberKeys, threshold, feeBps: 50, reserveWei, chainId: target.chainId, rollupId: target.rollupId, initCodeHash });
  const entries = kps.flatMap((kp, i) => attestationPosts({ vault, member: members[i].slice(2), claims: [signExitClaim(target, kp.secretKey, claim)] }).map((payload) => ({ payload })));
  const collected = collectExitQuorum(entries, { vault, claim, memberKeys, chainId: target.chainId, rollupId: target.rollupId });
  const args = buildFrontArgs(members, collected, payout);
  return { mirror, args, claim, payout, members, target, kps, collected, memberKeys };
}

const NOW = 1_900_000_000;
const code = (c) => (e) => e.code === c;

test("vault mirror: a 2-of-2 front pays amount − fee once; the same exit again is AlreadyFronted and pays nothing", async () => {
  const { mirror, args, payout } = await mirrorFixture();
  const amount = 400_000n * WEI_PER_UQOR;
  const r = await mirror.front(args.exit, args.signers, args.sigs, NOW);
  assert.equal(r.paidWei, amount - (amount * 50n) / 10_000n);
  assert.equal(mirror.owedOf(payout), amount);
  const before = mirror.balanceWei;
  await assert.rejects(mirror.front(args.exit, args.signers, args.sigs, NOW), code("AlreadyFronted"));
  assert.equal(mirror.balanceWei, before);
  assert.equal(mirror.paidTo(payout), r.paidWei);
});

test("vault mirror: one signature of two is NotEnoughSigners; signers out of order are refused", async () => {
  const { mirror, args } = await mirrorFixture();
  await assert.rejects(mirror.front(args.exit, args.signers.slice(0, 1), args.sigs.slice(0, 1), NOW), code("NotEnoughSigners"));
  await assert.rejects(mirror.front(args.exit, [...args.signers].reverse(), [...args.sigs].reverse(), NOW), code("SignersNotAscending"));
  // one member counted twice must not meet a 2-of-2 threshold (contract: `<=`, not `<`)
  await assert.rejects(mirror.front(args.exit, [args.signers[0], args.signers[0]], [args.sigs[0], args.sigs[0]], NOW), code("SignersNotAscending"));
});

test("vault mirror: every signature is checked, not only the first", async () => {
  const { mirror, args } = await mirrorFixture();
  const bad = Uint8Array.from(args.sigs[1]);
  bad[0] ^= 1;
  await assert.rejects(mirror.front(args.exit, args.signers, [args.sigs[0], bad], NOW), code("BadSignature"));
});

test("vault mirror: a signature for another payout, amount or a stale deadline is refused", async () => {
  const { mirror, args } = await mirrorFixture();
  await assert.rejects(mirror.front({ ...args.exit, payout: "0x" + "66".repeat(20) }, args.signers, args.sigs, NOW), code("BadSignature"));
  await assert.rejects(mirror.front({ ...args.exit, amountUqor: args.exit.amountUqor + 1n }, args.signers, args.sigs, NOW), code("BadSignature"));
  await assert.rejects(mirror.front(args.exit, args.signers, args.sigs, Number(args.exit.deadline) + 1), code("Expired"));
});

test("vault mirror: an empty reserve is NotEnoughLiquidity and does not mark the exit fronted", async () => {
  const { mirror, args } = await mirrorFixture({ reserveWei: 0n });
  await assert.rejects(mirror.front(args.exit, args.signers, args.sigs, NOW), code("NotEnoughLiquidity"));
  mirror.deposit(10n ** 18n);
  const r = await mirror.front(args.exit, args.signers, args.sigs, NOW);
  assert.ok(r.paidWei > 0n);
});

test("vault mirror: sweep repays what is owed once and forwards the rest to the payout", async () => {
  const { mirror, args, payout } = await mirrorFixture();
  const amount = 400_000n * WEI_PER_UQOR;
  const fronted = await mirror.front(args.exit, args.signers, args.sigs, NOW);
  mirror.payExitAddress(payout, amount + 7n);
  const s = await mirror.sweep(payout);
  assert.deepEqual(s, { repaidWei: amount, toPayoutWei: 7n });
  assert.deepEqual(await mirror.sweep(payout), { repaidWei: 0n, toPayoutWei: 0n });
  assert.equal(mirror.owedOf(payout), 0n);
  assert.equal(mirror.totalOwedWei, 0n);
  assert.equal(mirror.paidTo(payout), fronted.paidWei + 7n);
  assert.equal(mirror.balanceWei, 10n ** 18n - fronted.paidWei + amount);
});
