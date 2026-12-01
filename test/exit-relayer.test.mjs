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
