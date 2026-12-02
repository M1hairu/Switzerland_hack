// One offline end-to-end cycle (#215), from a sealed payment to the vault being repaid:
//
//   1. sealed pay      the user withdraws on L2 to the vault's CREATE2 exit address; the closed
//                      details (IBAN, reference) ride next to it in a sealed instruction.
//   2. inclusion       a public data receipt: the ciphertext and the L2 payment it names sit in one
//                      batch's inbox range. No plaintext, no key. It says nothing about execution.
//   3. execution       each watchtower replays the batch itself; only a withdrawal that executed
//                      AND a batch whose state root its replay reproduces get a signature.
//   4. front           a relayer collects the watchtowers' ML-DSA-87 attestations from the inbox
//                      and calls the vault's front while the batch is still in its window.
//   5. sweep           after finality the chain pays the exit address; one sweep repays the vault.
//
// A second relayer pass is refused by the vault (AlreadyFronted). Without the second signature or
// without reserve nothing is fronted, and the same exit address pays the user in full after
// finality: the ordinary exit. The disclosure ticket opens the sealed details for an auditor on a
// separate path; the exit never needs it.
//
// Everything runs on fixtures: an in-memory rollup ledger and ExitVaultMirror, no network.

import { encodeQledgerDeposit, encodeQledgerTx, signQledgerTx, hexToBech32, bytesToHex, QLEDGER_DEPOSIT_POSTER_PREFIX } from "@qorechain/rdk";
import { sealInstruction } from "./sealed.mjs";
import { replayDetailed, QledgerLedger } from "./replay.mjs";
import { makeDataReceipt, checkDataReceiptOffline } from "./data-receipt.mjs";
import { makeTicket, checkTicket } from "./disclose.mjs";
import { isFinal } from "./lifecycle.mjs";
import { signExitClaim, attestationPosts, claimsForExitAddress, recipientHex, EVM_CHAIN_ID_DIANA } from "./instant-exit.mjs";
import { collectExitQuorum, buildFrontArgs, ExitVaultMirror } from "./exit-relayer.mjs";
import { computeExitAddress, WEI_PER_UQOR } from "./exit-vault.mjs";

const norm = (h) => String(h).toLowerCase().replace(/^0x/, "");
export const PENDING = "BATCH_STATUS_PENDING";
export const FINAL = "BATCH_STATUS_FINALIZED";

/**
 * A watchtower's step: replay the batch's entries on its own copy of the parent state; if the
 * replay gives the batch's state root, sign (ML-DSA-87) every executed withdrawal to the payout's
 * exit address and return the inbox posts carrying the attestation. Otherwise sign nothing.
 */
export async function watchtowerAttest({ env, target, tower, parent, entries, batch, payout, initCodeHash, deadline }) {
  const r = replayDetailed(env, parent.clone(), entries);
  if (bytesToHex(r.stateRoot) !== norm(batch.stateRoot)) {
    return { member: tower.member, claims: [], posts: [], refused: "the replayed state root differs from the batch's state root" };
  }
  const { claims } = await claimsForExitAddress({
    vault: target.vault, initCodeHash, payout, batchIndex: batch.batchIndex, stateRoot: batch.stateRoot,
    withdrawals: r.withdrawals, deadline,
  });
  const signed = claims.map((c) => signExitClaim(target, tower.secretKey, c));
  const posts = signed.length ? attestationPosts({ vault: target.vault, member: tower.member, claims: signed }) : [];
  return { member: tower.member, claims, posts, refused: signed.length ? undefined : "no executed withdrawal to this exit address" };
}

/**
 * A relayer pass: anyone can run it, as often as they like. Fronts only while the batch is in its
 * challenge window; the vault, not the relayer, makes a repeat pay nothing.
 * @returns {{ fronted: boolean, paidWei: bigint, reason?: string, batchStatusAtFront?: string, usedTicket: false }}
 */
export async function relayPass({ vault, inbox, claim, batch, payout, quorum, memberKeys, now }) {
  const out = (fronted, paidWei, reason) => ({ fronted, paidWei, reason, usedTicket: false });
  if (isFinal(batch.status)) return out(false, 0n, "batch is final: the ordinary exit is open, a front would only cost the fee");
  const collected = collectExitQuorum(inbox, {
    vault: vault.target.vault, claim, memberKeys, chainId: vault.target.chainId, rollupId: vault.target.rollupId,
  });
  if (!collected.signers.length) return out(false, 0n, "NotEnoughSigners");
  const { exit, signers, sigs } = buildFrontArgs(quorum, collected, payout);
  try {
    const r = await vault.front(exit, signers, sigs, now);
    return { ...out(true, r.paidWei), batchStatusAtFront: batch.status };
  } catch (err) {
    if (!err.code) throw err;
    return out(false, 0n, err.code);
  }
}

/**
 * Run the whole cycle on fixtures. See test/scenario-cycle.test.mjs for the fixture shape.
 * Options on the fixture: `quorum` (vault members, default the signing watchtowers), `lie` (the
 * operator posts a wrong state root), `frontAfterFinal` (the relayer only runs after finality).
 */
export async function runCycle(fx) {
  const { env, payer, payout, initCodeHash, amountUqor, deadline, now } = fx;
  const target = { evmChainId: EVM_CHAIN_ID_DIANA, vault: `0x${norm(fx.vault)}`, chainId: env.chainId, rollupId: env.rollupId };
  const exitHex = norm(await computeExitAddress(target.vault, payout, initCodeHash));
  const exitQor = hexToBech32(exitHex, "qor");
  const recipients = [fx.payee, fx.auditor].map((p) => ({ member: p.member, encapsulationKey: p.publicKey }));

  // 1. sealed pay: a withdrawal that executes, and one in the same batch that cannot (too large)
  const withdraw = (nonce, amount) => encodeQledgerTx(signQledgerTx({ ...env, ...payer, nonce, recipient: exitQor, amount }));
  const txA = withdraw(0, amountUqor);
  const txB = withdraw(1, BigInt(fx.depositUqor) * 10n);
  const sealedA = sealInstruction({ ...env, txBytes: txA, recipients, body: fx.body });
  const sealedB = sealInstruction({ ...env, txBytes: txB, recipients, body: { ref: "too large to execute" } });
  const poster = "qor1payer";
  const entries = [
    { poster: `${QLEDGER_DEPOSIT_POSTER_PREFIX}qor1bridge`, payload: encodeQledgerDeposit(payer.accountId, BigInt(fx.depositUqor)) },
    { poster, payload: sealedA, txHash: "L1-A" }, { poster, payload: txA, txHash: "L1-A" },
    { poster, payload: sealedB, txHash: "L1-B" }, { poster, payload: txB, txHash: "L1-B" },
  ].map((e, i) => ({ ...e, seq: i + 1 }));

  // the operator's batch over the whole range, still inside its challenge window
  const parent = new QledgerLedger();
  const honest = replayDetailed(env, parent.clone(), entries);
  const root = bytesToHex(honest.stateRoot);
  const batch = { batchIndex: 0, status: PENDING, inboxStart: 0, inboxEnd: entries.length, stateRoot: fx.lie ? root.slice(0, -1) + (root.at(-1) === "0" ? "1" : "0") : root };

  // 2. public inclusion check, before finality
  const inclusionOf = (seq) => {
    const receipt = makeDataReceipt({ ...env, seq, entries, batch, requireFinal: false });
    return { receipt, check: checkDataReceiptOffline(receipt, entries[seq - 1].payload, entries[seq].payload), executed: honest.executed[seq] };
  };
  const inclusion = inclusionOf(2);
  const failed = inclusionOf(4);

  // 3. each watchtower replays and signs what executed
  const attestations = [];
  for (const tower of fx.watchtowers) {
    attestations.push(await watchtowerAttest({ env, target, tower, parent, entries, batch, payout, initCodeHash, deadline }));
  }
  const inbox = attestations.flatMap((a) => a.posts.map((payload) => ({ payload })));

  // 4. the vault and the relayer
  const members = fx.quorum ?? fx.watchtowers;
  const quorum = members.map((t) => `0x${norm(t.member)}`);
  const memberKeys = new Map(members.map((t) => [norm(t.member), bytesToHex(t.publicKey)]));
  const vault = new ExitVaultMirror({
    address: target.vault, members: quorum, memberKeys, threshold: fx.threshold, feeBps: fx.feeBps,
    reserveWei: fx.reserveWei, chainId: env.chainId, rollupId: env.rollupId, initCodeHash,
  });
  // the user's own view of the exit: its withdrawal in the batch, under the root the operator posted
  const toExit = (x) => { try { return recipientHex(x.recipient) === exitHex; } catch { return false; } };
  const w = honest.withdrawals.find(toExit);
  if (!w) throw new Error("the payment did not create a withdrawal to the exit address");
  const claim = {
    batchIndex: batch.batchIndex, stateRoot: batch.stateRoot, withdrawalIndex: Number(w.index),
    amountUqor: BigInt(w.amount), exitAddress: exitHex, deadline,
  };
  const pass = () => relayPass({ vault, inbox, claim, batch, payout, quorum, memberKeys, now });
  const finalize = () => {
    batch.status = FINAL;
    // 5. only a final batch's withdrawal is paid out by the chain, to the exit address
    vault.payExitAddress(payout, BigInt(w.amount) * WEI_PER_UQOR);
  };
  if (fx.frontAfterFinal) finalize();
  const firstPass = await pass();
  const secondPass = await pass();
  if (!fx.frontAfterFinal) finalize();
  const sweep = await vault.sweep(payout);
  const sweepAgain = await vault.sweep(payout);

  // the auditor's path: a ticket for this one payment, checked against the same two posts
  const ticket = makeTicket({ ...env, seq: 2, payload: sealedA, member: fx.auditor.member, decapsulationKey: fx.auditor.secretKey, issuer: fx.auditor.member });
  const ticketCheck = checkTicket(ticket, entries[1], entries[2]);

  return {
    exitAddress: exitHex, entries, batch, claim,
    inclusion, failed, attestations,
    firstPass, secondPass, final: { status: batch.status }, sweep, sweepAgain,
    vault: { balanceWei: vault.balanceWei, owedWei: vault.owedOf(payout) },
    payoutReceivedWei: vault.paidTo(payout),
    ordinaryExit: !firstPass.fronted,
    ticket: { ticket, check: ticketCheck },
    public: { receipt: inclusion.receipt, failedReceipt: failed.receipt },
    attestationPosts: inbox.map((e) => e.payload),
  };
}
