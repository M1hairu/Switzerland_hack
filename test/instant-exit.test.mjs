import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePqcKeypair } from "@qorechain/sdk";
import { bytesToHex } from "@qorechain/rdk";
import {
  exitMessageBytes, signExitClaim, verifyExitClaim, encodeAttestation, decodeAttestation,
  attestationPosts, ATTEST_MAGIC, MAX_CLAIMS_PER_POST, EVM_CHAIN_ID_DIANA,
} from "../src/instant-exit.mjs";
import { EXIT_DOMAIN } from "../src/exit-vault.mjs";

test("exit message + attestation round-trip with ML-DSA-87", () => {
  const kp = generatePqcKeypair();
  const target = {
    evmChainId: EVM_CHAIN_ID_DIANA,
    vault: "0x" + "11".repeat(20),
    chainId: "qorechain-diana",
    rollupId: "bergwacht-exit",
  };
  const claim = {
    batchIndex: 9,
    stateRoot: "aa".repeat(32),
    withdrawalIndex: 2,
    amountUqor: 750_000n,
    exitAddress: "22".repeat(20),
    deadline: 1_800_000_000,
  };
  const msg = exitMessageBytes(target, claim);
  assert.ok(msg.length > EXIT_DOMAIN.length);
  assert.equal(Buffer.from(msg.slice(0, EXIT_DOMAIN.length)).toString(), EXIT_DOMAIN);
  assert.equal(MAX_CLAIMS_PER_POST, 1);

  const signed = signExitClaim(target, kp.secretKey, claim);
  assert.equal(verifyExitClaim(target, bytesToHex(kp.publicKey), signed), true);
  const lied = { ...signed, claim: { ...claim, amountUqor: 1n } };
  assert.equal(verifyExitClaim(target, bytesToHex(kp.publicKey), lied), false);

  const att = { vault: target.vault, member: "33".repeat(20), claims: [signed] };
  const bytes = encodeAttestation(att);
  assert.equal(Buffer.from(bytes.slice(0, ATTEST_MAGIC.length)).toString(), ATTEST_MAGIC);
  assert.equal(attestationPosts(att).length, 1);
  const back = decodeAttestation(bytes);
  assert.ok(back);
  assert.equal(back.claims[0].claim.batchIndex, 9);
  assert.equal(back.claims[0].claim.withdrawalIndex, 2);
  assert.equal(String(back.claims[0].claim.amountUqor), "750000");
});
