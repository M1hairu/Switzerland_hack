// #215: one offline end-to-end cycle. A sealed payment (an L2 withdrawal to the vault's exit
// address, with closed bank details in the sealed instruction) → a public inclusion check (the
// ciphertext and its L2 payment in the same batch, no plaintext, no key) → inclusion is not
// execution → two watchtowers sign the exit, a relayer fronts it before finality → after finality
// the chain pays the exit address and one sweep repays the vault. A second relayer pass pays
// nothing (AlreadyFronted); without the second signature or the reserve the ordinary exit is still
// there; the disclosure ticket is a separate path. Nothing here touches the network (T15).

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { generatePqcKeypair } from "@qorechain/sdk";
import { qledgerKeypairFromSeed, kemKeypairFromSeed, bytesToHex } from "@qorechain/rdk";
import { runCycle } from "../src/scenario-cycle.mjs";
import { WEI_PER_UQOR } from "../src/exit-vault.mjs";

const IBAN = "CH93 0076 2011 6238 5295 7";
const REF = "RF18 5390 0754 7034";
const AMOUNT = 437_215n; // uqor; distinctive, so a leak of it in public JSON is visible
const FEE_BPS = 50;

const wt = () => ({ member: bytesToHex(randomBytes(20)), ...generatePqcKeypair() });
const towers = [wt(), wt()];

function fixture(extra = {}) {
  return {
    env: { chainId: "qorechain-diana", rollupId: "bergwacht-cycle" },
    payer: qledgerKeypairFromSeed(randomBytes(32)),
    auditor: { member: "qor1auditor", ...kemKeypairFromSeed(randomBytes(64)) },
    payee: { member: "qor1payee", ...kemKeypairFromSeed(randomBytes(64)) },
    depositUqor: 1_000_000n,
    amountUqor: AMOUNT,
    body: { iban: IBAN, ref: REF, name: "Muster AG" },
    vault: "0x" + bytesToHex(randomBytes(20)),
    payout: "0x" + bytesToHex(randomBytes(20)),
    initCodeHash: "0x" + bytesToHex(randomBytes(32)),
    watchtowers: towers,
    threshold: 2,
    feeBps: FEE_BPS,
    reserveWei: 10n ** 18n,
    now: 1_900_000_000,
    deadline: 1_900_003_600,
    ...extra,
  };
}

const wei = (uqor) => uqor * WEI_PER_UQOR;
const fee = (uqor) => (wei(uqor) * BigInt(FEE_BPS)) / 10_000n;

test("T15 cycle: front once before finality, second relayer pass pays nothing, one sweep after finality", async () => {
  const fx = fixture();
  const r = await runCycle(fx);

  // inclusion before finality: included, not yet final
  assert.equal(r.inclusion.check.included, true, JSON.stringify(r.inclusion.check.checks));
  assert.equal(r.inclusion.check.checks.sameBatch, true);
  assert.equal(r.inclusion.check.checks.batchFinal, false);

  // the front happened while the batch was still in its challenge window
  assert.equal(r.firstPass.fronted, true, r.firstPass.reason);
  assert.equal(r.firstPass.batchStatusAtFront.includes("FINAL"), false);
  assert.equal(r.firstPass.paidWei, wei(AMOUNT) - fee(AMOUNT));

  // the relayer runs again: the vault refuses, nothing is paid
  assert.equal(r.secondPass.fronted, false);
  assert.equal(r.secondPass.reason, "AlreadyFronted");
  assert.equal(r.secondPass.paidWei, 0n);

  // after finality the chain pays the exit address; one sweep repays the vault, the next pays nothing
  assert.equal(r.final.status.includes("FINAL"), true);
  assert.equal(r.sweep.repaidWei, wei(AMOUNT));
  assert.equal(r.sweep.toPayoutWei, 0n);
  assert.equal(r.sweepAgain.repaidWei, 0n);
  assert.equal(r.sweepAgain.toPayoutWei, 0n);
  assert.equal(r.vault.owedWei, 0n);
  assert.equal(r.vault.balanceWei, fx.reserveWei + fee(AMOUNT), "the vault ends with its reserve plus the fee");
  assert.equal(r.payoutReceivedWei, wei(AMOUNT) - fee(AMOUNT), "the user got the amount minus the fee, once");
  assert.equal(r.ordinaryExit, false);
});

test("included ≠ executed: a second sealed payment in the same batch is included, did not execute, and is never fronted", async () => {
  const r = await runCycle(fixture());
  assert.equal(r.failed.check.included, true, JSON.stringify(r.failed.check.checks));
  assert.equal(r.failed.executed, false);
  assert.equal(r.inclusion.executed, true);
  assert.equal(r.failed.receipt.proves, "inclusion");
  assert.equal("executed" in r.failed.receipt, false, "the inclusion receipt makes no claim about execution");
  // the watchtowers signed exactly one claim: the payment that executed
  for (const a of r.attestations) {
    assert.equal(a.claims.length, 1);
    assert.equal(a.claims[0].amountUqor, AMOUNT);
  }
});

test("the public receipt and the attestations carry no IBAN, no amount, no reference and no content key; the ticket is a separate path", async () => {
  const fx = fixture();
  const r = await runCycle(fx);
  const publicText = JSON.stringify(r.public, (_k, v) => (typeof v === "bigint" ? String(v) : v instanceof Uint8Array ? bytesToHex(v) : v));
  const secrets = [IBAN, IBAN.replace(/ /g, ""), REF, REF.replace(/ /g, ""), "Muster AG", String(AMOUNT), r.ticket.ticket.contentKey,
    bytesToHex(fx.auditor.secretKey), bytesToHex(fx.payee.secretKey)];
  for (const s of secrets) assert.equal(publicText.toLowerCase().includes(s.toLowerCase()), false, `public artifacts leak ${s.slice(0, 12)}…`);
  assert.equal(r.public.receipt.type, "bergwacht-data-receipt");
  // the attestations carry the exit amount (the vault pays it, and the L2 withdrawal is public anyway), never the closed details
  const posts = r.attestationPosts.map((p) => Buffer.from(p).toString("latin1")).join("|");
  assert.ok(r.attestationPosts.length >= 2);
  for (const s of [IBAN, IBAN.replace(/ /g, ""), REF, "Muster AG"]) assert.equal(posts.includes(s), false);
  assert.equal(posts.includes(Buffer.from(r.ticket.ticket.contentKey, "hex").toString("latin1")), false);

  // the auditor's ticket opens this one payment, checked against the same posts, and plays no part in the exit
  assert.equal(r.ticket.check.valid, true, JSON.stringify(r.ticket.check.checks));
  assert.equal(r.ticket.check.body.iban, IBAN);
  assert.equal(r.ticket.check.body.amount, String(AMOUNT));
  assert.equal(r.firstPass.usedTicket, false);
});

test("only one watchtower signed: no front (NotEnoughSigners), the ordinary exit still pays the full amount after finality", async () => {
  const fx = fixture({ watchtowers: [towers[0]], quorum: towers });
  const r = await runCycle(fx);
  assert.equal(r.firstPass.fronted, false);
  assert.equal(r.firstPass.reason, "NotEnoughSigners");
  assert.equal(r.firstPass.paidWei, 0n);
  assert.equal(r.ordinaryExit, true);
  assert.equal(r.sweep.repaidWei, 0n);
  assert.equal(r.sweep.toPayoutWei, wei(AMOUNT), "no fee on the ordinary exit");
  assert.equal(r.payoutReceivedWei, wei(AMOUNT));
  assert.equal(r.vault.balanceWei, fx.reserveWei);
});

test("empty reserve: no front (NotEnoughLiquidity), nothing marked fronted, the ordinary exit pays in full after finality", async () => {
  const fx = fixture({ reserveWei: 0n });
  const r = await runCycle(fx);
  assert.equal(r.firstPass.fronted, false);
  assert.equal(r.firstPass.reason, "NotEnoughLiquidity");
  assert.equal(r.secondPass.reason, "NotEnoughLiquidity", "a refused front is not recorded as fronted");
  assert.equal(r.ordinaryExit, true);
  assert.equal(r.sweep.toPayoutWei, wei(AMOUNT));
  assert.equal(r.payoutReceivedWei, wei(AMOUNT));
  assert.equal(r.vault.balanceWei, 0n);
});

test("a watchtower whose replay disagrees with the batch's state root signs nothing", async () => {
  const fx = fixture({ lie: true });
  const r = await runCycle(fx);
  for (const a of r.attestations) {
    assert.equal(a.posts.length, 0);
    assert.match(a.refused, /state root/);
  }
  assert.equal(r.firstPass.fronted, false);
  assert.equal(r.firstPass.reason, "NotEnoughSigners");
});

test("after finality the relayer does not front: the ordinary exit is already open", async () => {
  const r = await runCycle(fixture({ frontAfterFinal: true }));
  assert.equal(r.firstPass.fronted, false);
  assert.match(r.firstPass.reason, /final/);
  assert.equal(r.ordinaryExit, true);
  assert.equal(r.payoutReceivedWei, wei(AMOUNT));
});
