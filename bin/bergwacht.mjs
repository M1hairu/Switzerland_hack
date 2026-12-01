#!/usr/bin/env node
// Bergwacht: a post-quantum payment rollup on QoreChain.
// Public settlement, sealed payment instructions (ML-KEM-1024), an always-on watchtower.
//
//   bergwacht help
//
// Testnet only. Built on @qorechain/rdk; the rollup lifecycle follows QoreChain's Workshop 4
// example (github.com/qorechain/build-before-qday, Apache-2.0).

import { writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  signQledgerTx, encodeQledgerTx, decodeQledgerTx, planQledgerBatch, postRollupDataMsg, signerFromEnv, createRdkRegistry,
  verifyQledgerTx, qledgerKeypairFromSeed, hexToBytes,
  qledgerWithdrawalProof, buildSettlementReceipt, verifySettlementReceipt, decodeRdkTxError,
  kemKeyFingerprint, QledgerLedger,
} from "@qorechain/rdk";
import {
  DIR, CHAIN, EXPLORER, rdk, rest, c, short, qor, sleep, ROLES, USERS, createAccount, loadAccount, hasAccount,
  kemKeys, kemKeyring, rotateKemSeed, l2Keys, connect, check, waitBlocks, state, save, rollupId, log, bytesToHex, stripAnsi,
} from "../src/lib.mjs";
import { sealInstruction, parseInstructionPost, openInstruction, pairInstructions, recipientsFromChain, l2TxHash } from "../src/sealed.mjs";
import { batchEntries, entriesBetween } from "../src/inbox.mjs";
import { wallet } from "../src/wallet.mjs";
import { Replayer, isFinal, isRejected, batchKey } from "../src/watchtower.mjs";
import { encodeLink, replayDetailed, isLinkPost } from "../src/replay.mjs";
import { makeTicket, checkTicket } from "../src/disclose.mjs";
import { paymentFinality } from "../src/finality.mjs";
import { makeDataReceipt, checkDataReceiptOffline } from "../src/data-receipt.mjs";
import { verifyReceiptDurable } from "../src/receipt.mjs";
import { quoteFastExit, assertLpCanPay, fingerprintKem, openExposure } from "../src/fastexit.mjs";
import { makeCoverageBody, coverageMessage } from "../src/coverage.mjs";
import { inboxAlerts, alertLevel } from "../src/alerts.mjs";
import { invoiceConflicts } from "../src/conflicts.mjs";
import { makeMismatchAlert, formatMismatchAlert } from "../src/mismatch.mjs";
import { withValidityAxis } from "../src/receipt.mjs";
import { SigningStargateClient, GasPrice } from "@cosmjs/stargate";
import { qorToEvm, evmToQor, pqcSign, pqcVerify } from "@qorechain/sdk";
import { pqcKeypairFromEnv } from "@qorechain/rdk";
import { settler, saveSettler, registerPqc, openWindow, windowStatus, walletFor, publicClient, ARTIFACT, ARTIFACT_EXIT } from "../src/evm.mjs";
import { sealExitPacket, openExitPacket, makeExitCancel, checkExitCancel } from "../src/exit-packet.mjs";
import { createChallengeClock } from "../src/challenge-clock.mjs";
import { createChallengeTracker } from "../src/challenge-retry.mjs";
import { applyLieToBatchInput, LIE_SHAPES } from "../src/fraud-drill.mjs";
import { assertRecipientsBound } from "../src/recipient-bind.mjs";
import { makeWithdrawPassport, checkWithdrawPassportShape } from "../src/withdraw-passport.mjs";
import { signExitClaim, attestationPosts } from "../src/instant-exit.mjs";
import { collectExitQuorum, buildFrontArgs, assertNotAlreadyFronted, exitIdOf } from "../src/exit-relayer.mjs";
import { anonymizeBoardRows } from "../src/peer-anon.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EVIDENCE = path.join(ROOT, "evidence");
const MAX_MEMO = 280;
const addr = (role) => loadAccount(role).address;
const toUqor = (q) => {
  const v = Math.round(Number(q) * 1e6);
  if (!Number.isFinite(v) || v <= 0) throw new Error(`bad amount: ${q}`);
  return v;
};

function flags(args) {
  const out = { _: [] };
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) {
      const k = args[i].slice(2);
      const v = args[i + 1] && !args[i + 1].startsWith("--") ? args[++i] : true;
      out[k] = v;
    } else out._.push(args[i]);
  }
  return out;
}

const replayers = new Map();
function replayer(id = rollupId()) {
  if (!replayers.has(id)) replayers.set(id, new Replayer(id, { ours: new Set(ROLES.filter(hasAccount).map((r) => loadAccount(r).address)) }));
  return replayers.get(id);
}

/** A user's next L2 nonce, from an independent replay of the inbox (batched and pending posts). */
async function nonceOf(user) {
  const pv = await replayer().preview();
  return pv.ledger.get(l2Keys(user).accountId).nonce;
}

/**
 * Executed flags and links for an inbox range, replayed from an empty state. Exact for our own
 * accounts when the range starts before they first appear (as with `bw use`).
 */
function rangeContext(id, entries) {
  const r = replayDetailed({ chainId: CHAIN, rollupId: id }, new QledgerLedger(), entries);
  return { executed: r.executed, links: r.links };
}
const sinceSeq = () => Number(state.sinceSeq ?? 0);

/** The last final batch that carried one of our posts. */
async function ourLastFinalBatch(id) {
  const tip = await replayer(id).sync();
  const fin = tip.ourBatches.filter((o) => o.final).sort((x, y) => y.submittedAt - x.submittedAt);
  if (!fin.length) throw new Error("none of our posts is in a final batch yet");
  return fin[0].index;
}
const shared = () => Boolean(state.shared);

/** Send [sealed instruction, L2 tx] as ONE hybrid-signed QoreChain transaction from `from`'s wallet. */
async function postPair(from, id, post, txBytes, what) {
  const w = await wallet(from);
  const poster = addr(from);
  const msgs = [postRollupDataMsg({ poster, rollupId: id, data: post }), postRollupDataMsg({ poster, rollupId: id, data: txBytes })];
  let res;
  try {
    res = await w.signAndBroadcast(msgs, "auto");
  } catch (e) {
    throw new Error(`${what} refused: ${e.message}`);
  }
  console.log(`  ${c.g("ok")}  ${what}  ${c.d(`block ${res.height}  ${EXPLORER}${res.transactionHash}`)}`);
  console.log(c.d(`      one tx, two posts: sealed instruction (${post.length} B, ML-KEM-1024) + L2 tx ${short(bytesToHex(l2TxHash(txBytes)))} (ML-DSA-44)`));
  log({ kind: "tx", what: stripAnsi(what), height: res.height, hash: res.transactionHash });
  return res;
}

const cmds = {
  // ---------- setup ----------
  async init() {
    for (const role of ROLES) {
      const a = await createAccount(role);
      const l2 = a.l2Seed ? c.d(`  L2 ${short(bytesToHex(l2Keys(role).accountId))}`) : "";
      console.log(`${role.padEnd(9)} ${a.address}${l2}`);
    }
    console.log(c.d(`\nkeys in ${DIR} (mode 0600, never printed)`));
    console.log(c.d("guest on bergwacht-1: send ~60 QOR to operator above, then: bergwacht fund / keys / use bergwacht-1"));
    console.log(c.d("own rollup (optional): fund operator with ~12,100 QOR (stake 10k + bond 1k + fees), then: bergwacht fund && create"));
  },

  async balances() {
    for (const role of ROLES) {
      if (!hasAccount(role)) continue;
      const b = await rest.getBalance(addr(role)).catch(() => "0");
      console.log(`${role.padEnd(9)} ${addr(role)}  ${qor(b)}`);
    }
  },

  // Operator pays a few QOR to every other account for fees.
  async fund(amount = "3") {
    const w = await wallet("operator");
    for (const role of ROLES.filter((r) => r !== "operator")) {
      const have = BigInt(await rest.getBalance(addr(role)).catch(() => "0"));
      if (have >= 1_000_000n) { console.log(`  ${role.padEnd(9)} has ${qor(have)}: skip`); continue; }
      const res = await w.bankSend(addr(role), [{ denom: "uqor", amount: String(toUqor(amount)) }], { fee: "auto" });
      console.log(`  ${c.g("ok")}  ${amount} QOR → ${role}  ${c.d(`${EXPLORER}${res.transactionHash}`)}`);
      log({ kind: "tx", what: `operator → ${role} ${amount} QOR (fees)`, hash: res.transactionHash });
    }
  },

  // Each party publishes its ML-KEM-1024 key in QoreChain's KEM registry (the public phone book).
  async keys() {
    for (const role of ["auditor", "watcher", ...USERS]) {
      const local = kemKeys(role);
      const on = await rest.getKemKey(addr(role)).catch(() => undefined);
      const fp = bytesToHex(kemKeyFingerprint(local.publicKey)).slice(0, 16);
      if (on && on.publicKey.toLowerCase() === bytesToHex(local.publicKey)) {
        console.log(`  ${role.padEnd(8)} ML-KEM-1024 key on chain since block ${on.registeredHeight}  ${c.d(`fp ${fp}…`)}`);
        continue;
      }
      const tx = await connect(role);
      check(await tx.registerKemKey({ publicKey: local.publicKey }, { fee: "auto" }), `${role}: register ML-KEM-1024 key ${c.d(`fp ${fp}…`)}`);
    }
  },

  // ---------- rollup lifecycle ----------
  async rollups() {
    const all = await rest.listRollups();
    const params = await rest.getParams();
    console.log(c.b(`Rollups on the QoreChain testnet: ${all.length}`) + c.d(`   (stake ${qor(params.minStakeForRollup)}, submitter bond ${qor(params.minSubmitterBond)})`));
    for (const r of all.sort((a, b) => b.createdHeight - a.createdHeight)) {
      const st = r.status.replace("ROLLUP_STATUS_", "").toLowerCase();
      console.log(`  ${r.rollupId.padEnd(26)} ${(st === "active" ? c.g : c.d)(st.padEnd(8))} ${r.settlementMode.replace("SETTLEMENT_MODE_", "").toLowerCase().padEnd(12)} since block ${r.createdHeight}`);
    }
  },

  async create(name) {
    const tx = await connect("operator");
    const params = await rest.getParams();
    const id = state.rollupId ?? name ?? `bergwacht-${Date.now().toString(36).slice(-5)}`;
    console.log(c.b(`operator ${tx.address}, rollup ${id}`));
    if (!state.rollupId) {
      check(await tx.createRollup({ rollupId: id, profile: "nft", vmType: "native", stakeAmount: params.minStakeForRollup, executionVm: "qledger-v1", sequencing: "based" }, { fee: "auto" }),
        `createRollup: optimistic, qledger-v1, based sequencing (stake ${qor(params.minStakeForRollup)})`);
      state.rollupId = id;
      state.batches = {};
      save();
    }
    if (!state.bonded) {
      check(await tx.bondRollupSubmitter({ rollupId: id, amount: params.minSubmitterBond }, { fee: "auto" }), `bond the submitter (${qor(params.minSubmitterBond)})`);
      state.bonded = true; save();
    }
  },

  async bond() {
    const id = rollupId();
    const tx = await connect("operator");
    const params = await rest.getParams();
    const have = BigInt((await rest.getSubmitterBond(id, tx.address)).amount);
    const need = BigInt(params.minSubmitterBond) - have;
    if (need <= 0n) { console.log(`bond ${qor(have)}: nothing to add`); return; }
    check(await tx.bondRollupSubmitter({ rollupId: id, amount: need.toString() }, { fee: "auto" }), `bond +${qor(need)}`);
  },

  // Operator credits a user's L2 account from QoreChain (QOR goes into the rollup's escrow).
  async deposit(user, amount) {
    if (!USERS.includes(user) || !amount) throw new Error("usage: bergwacht deposit <ana|ben> <QOR>");
    const id = rollupId();
    const tx = await connect("operator");
    check(await tx.depositToRollup({ rollupId: id, account: l2Keys(user).accountId, amount: toUqor(amount) }, { fee: "auto" }), `deposit ${amount} QOR for ${user}`);
  },

  // Run Bergwacht on an existing based qledger-v1 rollup: anyone may post, deposit, withdraw
  // and challenge there; its operator batches our posts with ML-DSA-87 anchors.
  async use(id) {
    if (!id) throw new Error("usage: bergwacht use <rollup-id>   (or: bergwacht use own)");
    if (id === "own") { delete state.shared; delete state.sinceSeq; delete state.rollupId; save(); console.log("back to our own rollup: bergwacht create"); return; }
    const r = await rest.getRollup(id);
    const inbox = await rest.getInbox(id);
    if (inbox.sequencing !== "based") throw new Error(`${id} is not based-sequenced: we could not post to it`);
    state.rollupId = id; state.shared = true; state.sinceSeq = inbox.headSequence; save();
    console.log(`using ${c.b(id)} (operator ${short(r.creator)}), our posts start after #${inbox.headSequence}`);
    console.log(c.d("replaying its history once so our watchtower has the full state (cached afterwards)…"));
    const tip = await replayer(id).sync();
    console.log(`  ${c.g("ok")}  replayed to inbox #${tip.inboxEnd}; ${tip.pending.length} batches still in their challenge window`);
  },

  // Each user links its QoreChain wallet to its L2 account: an ML-DSA-44 signature by the L2 key
  // over the wallet address, posted from that wallet. Sealed instructions only bind through it.
  async link() {
    const id = rollupId();
    const pv = await replayer(id).preview();
    for (const u of USERS) {
      const k = l2Keys(u);
      if (pv.links.get(bytesToHex(k.accountId)) === addr(u)) { console.log(`  ${u.padEnd(4)} already linked`); continue; }
      const w = await wallet(u);
      const payload = encodeLink({ chainId: CHAIN, rollupId: id, poster: addr(u), publicKey: k.publicKey, secretKey: k.secretKey });
      const res = await w.signAndBroadcast([postRollupDataMsg({ poster: addr(u), rollupId: id, data: payload })], "auto");
      console.log(`  ${c.g("ok")}  ${u}: wallet ${short(addr(u))} ↔ L2 ${short(bytesToHex(k.accountId))} (ML-DSA-44 link, ${payload.length} B)  ${c.d(`${EXPLORER}${res.transactionHash}`)}`);
      log({ kind: "tx", what: `${u} links wallet to L2 account`, height: res.height, hash: res.transactionHash });
    }
  },

  // ---------- payments ----------
  async pay(...args) {
    const f = flags(args);
    const [from, to, amount] = f._;
    if (!USERS.includes(from) || !USERS.includes(to) || !amount) throw new Error('usage: bergwacht pay <from> <to> <QOR> --ref INV-1 --memo "…"');
    const memo = String(f.memo ?? "");
    if (Buffer.byteLength(memo) > MAX_MEMO) throw new Error(`memo is limited to ${MAX_MEMO} bytes (the inbox takes 6 KiB per post)`);
    const id = rollupId();
    const nonce = await nonceOf(from);
    const l2 = signQledgerTx({ chainId: CHAIN, rollupId: id, ...l2Keys(from), nonce, to: l2Keys(to).accountId, amount: toUqor(amount) });
    const txBytes = encodeQledgerTx(l2);
    // Default v1: ML-KEM to payer+payee+auditor (audit + coverage). --signed: v2 payerSig, one recipient (payee).
    const body = { ref: String(f.ref ?? ""), memo, payer: from, payee: to };
    let post, tag;
    if (f["stale-auditor"]) {
      const old = kemKeyring("auditor")[1];
      if (!old) throw new Error("no rotated-out auditor key: run  bergwacht rotate auditor  first");
      const recipients = await recipientsFromChain(rest, [addr(from), addr(to)]);
      recipients.push({ member: addr("auditor"), encapsulationKey: old.publicKey });
      console.log(c.y("  (simulating a payer that cached the auditor's OLD key)"));
      post = sealInstruction({ chainId: CHAIN, rollupId: id, txBytes, recipients, body });
      tag = "sealed";
    } else if (f.signed != null) {
      const recipients = await recipientsFromChain(rest, [addr(to)]);
      await assertRecipientsBound(rest, recipients);
      post = sealInstruction({ chainId: CHAIN, rollupId: id, txBytes, recipients, body, signer: l2Keys(from) });
      tag = "sealed+signed";
    } else {
      const recipients = await recipientsFromChain(rest, [addr(from), addr(to), addr("auditor")]);
      await assertRecipientsBound(rest, recipients);
      post = sealInstruction({ chainId: CHAIN, rollupId: id, txBytes, recipients, body });
      tag = "sealed";
    }
    await postPair(from, id, post, txBytes, `${from} pays ${to} ${amount} QOR  ${c.cy(`[${tag}: ${f.ref ?? "no ref"}]`)}`);
  },

  // A user asks to leave the rollup: an L2 withdrawal to its own qor1 address, with a sealed reason.
  async exit(...args) {
    const f = flags(args);
    const [user, amount] = f._;
    if (!USERS.includes(user) || !amount) throw new Error('usage: bergwacht exit <user> <QOR> --ref W-1 --memo "…"');
    if (Buffer.byteLength(String(f.memo ?? "")) > MAX_MEMO) throw new Error(`memo is limited to ${MAX_MEMO} bytes`);
    const id = rollupId();
    const nonce = await nonceOf(user);
    const l2 = signQledgerTx({ chainId: CHAIN, rollupId: id, ...l2Keys(user), nonce, recipient: addr(user), amount: toUqor(amount) });
    const txBytes = encodeQledgerTx(l2);
    const body = { ref: String(f.ref ?? ""), memo: String(f.memo ?? ""), payer: user, payee: addr(user) };
    let post, tag;
    if (f.signed != null) {
      const recipients = await recipientsFromChain(rest, [addr(user)]);
      await assertRecipientsBound(rest, recipients);
      post = sealInstruction({ chainId: CHAIN, rollupId: id, txBytes, recipients, body, signer: l2Keys(user) });
      tag = "sealed+signed";
    } else {
      const recipients = await recipientsFromChain(rest, [addr(user), addr("auditor")]);
      await assertRecipientsBound(rest, recipients);
      post = sealInstruction({ chainId: CHAIN, rollupId: id, txBytes, recipients, body });
      tag = "sealed";
    }
    await postPair(user, id, post, txBytes, `${user} withdraws ${amount} QOR to QoreChain  ${c.cy(`[${tag}: ${f.ref ?? "no ref"}]`)}`);
  },

  // Quote a fast exit without posting: fee, LP exposure, pinned LP ML-KEM key.
  async "quote-fastexit"(...args) {
    const f = flags(args);
    const [user, amount] = f._;
    if (!USERS.includes(user) || !amount) throw new Error("usage: bergwacht quote-fastexit <user> <QOR> [--fee-bps 50]");
    const lp = "watcher";
    const feeBps = Number(f["fee-bps"] ?? 50);
    const on = await rest.getKemKey(addr(lp));
    const q = quoteFastExit({
      amountUqor: BigInt(toUqor(amount)),
      feeBps,
      lpPaid: state.lpPaid ?? {},
      maxExposureUqor: state.lpMaxExposureUqor !== undefined ? BigInt(state.lpMaxExposureUqor) : 5_000_000n,
      lpKemFpOnChain: on ? fingerprintKem(on.publicKey) : undefined,
      lpKemFpPinned: state.lpKemFp,
    });
    console.log(c.b(`fast-exit quote for ${user}: ${amount} QOR`));
    console.log(`  LP would pay ${qor(q.payUqor)} now (fee ${q.feeBps / 100}%); open exposure ${qor(q.openExposureUqor)} / cap ${qor(q.maxExposureUqor)}`);
    if (q.lpKemFpOnChain) console.log(`  LP ML-KEM on chain ${short(q.lpKemFpOnChain)}${q.lpKemFpPinned ? (q.lpKemFpPinned.toLowerCase() === q.lpKemFpOnChain.toLowerCase() ? c.g("  matches pin") : c.r("  PIN MISMATCH")) : c.d("  (no pin yet: bergwacht pin-lp)")}`);
    if (q.ok) console.log(`  ${c.g("ok")}  LP would accept`);
    else { console.log(`  ${c.r("refused")}: ${q.reasons.join("; ")}`); process.exitCode = 2; }
  },

  // Pin the LP's current on-chain ML-KEM fingerprint; fastexit/lp refuse a silent key swap.
  async "pin-lp"() {
    const lp = "watcher";
    const on = await rest.getKemKey(addr(lp));
    if (!on) throw new Error("LP has no ML-KEM key on chain: run bergwacht keys");
    state.lpKemFp = fingerprintKem(on.publicKey);
    if (state.lpMaxExposureUqor === undefined) state.lpMaxExposureUqor = String(5_000_000);
    save();
    console.log(`  pinned LP ML-KEM ${short(state.lpKemFp)}; max open exposure ${qor(state.lpMaxExposureUqor)}`);
  },

  // Fast exit: the user withdraws to the liquidity provider (our watcher) and seals "pay me here".
  // The LP pays at once after checking, in its own replay, that the withdrawal executes; it
  // collects the withdrawal itself after the challenge window. No waiting for the user.
  async fastexit(...args) {
    const f = flags(args);
    const [user, amount] = f._;
    if (!USERS.includes(user) || !amount) throw new Error("usage: bergwacht fastexit <user> <QOR> [--fee-bps 50]");
    const id = rollupId();
    const lp = "watcher";
    const feeBps = Number(f["fee-bps"] ?? 50);
    const on = await rest.getKemKey(addr(lp));
    const q = quoteFastExit({
      amountUqor: BigInt(toUqor(amount)),
      feeBps,
      lpPaid: state.lpPaid ?? {},
      maxExposureUqor: state.lpMaxExposureUqor !== undefined ? BigInt(state.lpMaxExposureUqor) : 5_000_000n,
      lpKemFpOnChain: on ? fingerprintKem(on.publicKey) : undefined,
      lpKemFpPinned: state.lpKemFp,
    });
    assertLpCanPay(q);
    const nonce = await nonceOf(user);
    const l2 = signQledgerTx({ chainId: CHAIN, rollupId: id, ...l2Keys(user), nonce, recipient: addr(lp), amount: toUqor(amount) });
    const txBytes = encodeQledgerTx(l2);
    const body = { ref: `FX-${Date.now().toString(36)}`, memo: "fast exit", payer: user, payee: addr(lp), fastExit: { payTo: addr(user), feeBps } };
    let post, tag;
    if (f.signed != null) {
      const recipients = await recipientsFromChain(rest, [addr(lp)]);
      await assertRecipientsBound(rest, recipients);
      post = sealInstruction({ chainId: CHAIN, rollupId: id, txBytes, recipients, body, signer: l2Keys(user) });
      tag = "sealed+signed";
    } else {
      const recipients = await recipientsFromChain(rest, [addr(user), addr(lp), addr("auditor")]);
      await assertRecipientsBound(rest, recipients);
      post = sealInstruction({ chainId: CHAIN, rollupId: id, txBytes, recipients, body });
      tag = "sealed";
    }
    await postPair(user, id, post, txBytes, `${user} fast-exits ${amount} QOR through the LP ${c.cy(`[${tag}: pay ${short(addr(user))}, fee ${feeBps / 100}%]`)}`);
    console.log(c.d(`  quote ok (pay ${qor(q.payUqor)}); next: bergwacht lp`));
  },

  // Seal a withdrawal for the watchtower to post later at --release-height (offline user → tower).
  async "exit-packet"(...args) {
    const f = flags(args);
    const [user, amount] = f._;
    if (!USERS.includes(user) || !amount) throw new Error("usage: bergwacht exit-packet <user> <QOR> --release-height N [--seq 1] [--to qor1…]");
    const id = rollupId();
    const tip = await rest.getLatestHeight();
    const releaseHeight = Number(f["release-height"] ?? tip + 10);
    const seq = Number(f.seq ?? 1);
    const recipient = f.to ? String(f.to) : addr(user);
    const nonce = await nonceOf(user);
    const l2 = signQledgerTx({ chainId: CHAIN, rollupId: id, ...l2Keys(user), nonce, recipient, amount: toUqor(amount) });
    const txBytes = encodeQledgerTx(l2);
    const tower = "watcher";
    const kem = await rest.getKemKey(addr(tower));
    if (!kem) throw new Error("watcher has no ML-KEM key: bergwacht keys");
    const packet = sealExitPacket({
      chainId: CHAIN, rollupId: id, txBytes, signer: l2Keys(user),
      tower: addr(tower), towerKem: kem.publicKey, releaseHeight, seq,
    });
    mkdirSync(EVIDENCE, { recursive: true });
    const file = path.join(EVIDENCE, `exit-packet-${id}-${user}-${seq}.json`);
    writeFileSync(file, JSON.stringify(packet, null, 2));
    const opened = openExitPacket(packet, {
      chainId: CHAIN, rollupId: id, tower: addr(tower), towerKem: kem.publicKey,
      towerSk: kemKeys(tower).secretKey, height: tip, ledgerNonce: nonce,
    });
    console.log(`  ${c.g("ok")}  exit packet → ${path.relative(ROOT, file)}`);
    console.log(`  release_height ${releaseHeight} (tip ${tip}); tower check now: ${opened.status}${opened.reason ? ` (${opened.reason})` : ""}`);
    console.log(c.d(`  next: bergwacht release-exit-packet ${path.relative(ROOT, file)}  when tip ≥ ${releaseHeight}`));
  },

  async "release-exit-packet"(file) {
    if (!file || !existsSync(file)) throw new Error("usage: bergwacht release-exit-packet <exit-packet.json>");
    const id = rollupId();
    const packet = JSON.parse(readFileSync(file, "utf8"));
    const tower = "watcher";
    const kem = await rest.getKemKey(addr(tower));
    if (!kem) throw new Error("watcher has no ML-KEM key");
    const tip = await rest.getLatestHeight();
    const pv = await replayer(id).preview();
    const acct = packet.header?.account ? (() => { try { return hexToBytes(packet.header.account); } catch { return null; } })() : null;
    // ledger.get may want Uint8Array account id
    let n;
    try { n = acct ? pv.ledger.get(acct)?.nonce : undefined; } catch { n = undefined; }
    const opened = openExitPacket(packet, {
      chainId: CHAIN, rollupId: id, tower: addr(tower), towerKem: kem.publicKey,
      towerSk: kemKeys(tower).secretKey, height: tip, ledgerNonce: n,
    });
    if (opened.status !== "ready") {
      console.log(c.y(`  ${opened.status}: ${opened.reason ?? ""} (tip ${tip}, release ${packet.header?.release_height})`));
      process.exitCode = 2;
      return;
    }
    const w = await wallet(tower);
    const msgs = [postRollupDataMsg({ poster: addr(tower), rollupId: id, data: opened.txBytes })];
    const res = await w.signAndBroadcast(msgs, "auto");
    console.log(`  ${c.g("ok")}  tower posted exit withdrawal  ${c.d(`block ${res.height}  ${EXPLORER}${res.transactionHash}`)}`);
    log({ kind: "tx", what: `release exit packet seq ${packet.header.seq}`, hash: res.transactionHash });
  },

  // The LP side: pay every valid fast exit sealed to us, once; give the user an ML-DSA-87 receipt.
  async lp() {
    const id = rollupId();
    const lp = "watcher";
    const me = addr(lp);
    const on = await rest.getKemKey(me);
    if (state.lpKemFp && on && fingerprintKem(on.publicKey).toLowerCase() !== state.lpKemFp.toLowerCase()) {
      throw new Error(`LP ML-KEM on chain ${short(fingerprintKem(on.publicKey))} ≠ pin ${short(state.lpKemFp)}: refuse to pay`);
    }
    const pv = await replayer(id).preview();
    const { pairs } = pairInstructions(pv.entries, { executed: pv.executed, links: pv.links });
    state.lpPaid ??= {};
    const ring = kemKeyring(lp);
    const maxExp = state.lpMaxExposureUqor !== undefined ? BigInt(state.lpMaxExposureUqor) : 5_000_000n;
    let paid = 0;
    for (const p of pairs) {
      if (!p.post.members.includes(me)) continue;
      const key = bytesToHex(p.post.txHash);
      if (state.lpPaid[key]) continue;
      let o;
      for (const kp of ring) { try { o = openInstruction({ chainId: CHAIN, rollupId: id, post: p.post, member: me, decapsulationKey: kp.secretKey, txBytes: p.txBytes }); break; } catch { /* next key */ } }
      if (!o?.valid || !o.body.fastExit) continue;
      const tx = decodeQledgerTx(p.txBytes);
      if (tx.recipient !== me) { console.log(c.y(`  #${pv.entries[p.i].seq}: withdrawal is not to the LP: skip`)); continue; }
      const w = pv.withdrawals.find((x) => x.recipient === me && x.amount === tx.amount && !Object.values(state.lpPaid).some((q) => q.index === String(x.index)));
      if (!w) { console.log(c.y(`  #${pv.entries[p.i].seq}: no matching withdrawal in our replay yet`)); continue; }
      const feeBps = Number(o.body.fastExit.feeBps ?? 50);
      const q = quoteFastExit({ amountUqor: tx.amount, feeBps, lpPaid: state.lpPaid, maxExposureUqor: maxExp });
      if (!q.ok) { console.log(c.y(`  #${pv.entries[p.i].seq}: skip — ${q.reasons.join("; ")}`)); continue; }
      const pay = BigInt(q.payUqor);
      const wl = await wallet(lp);
      const res = await wl.bankSend(o.body.fastExit.payTo, [{ denom: "uqor", amount: String(pay) }], { fee: "auto" });
      // ML-DSA-87 receipt from the LP: what was paid against which withdrawal
      const pqc = await pqcKeypairFromEnv(rdk, me, { QORE_MNEMONIC: loadAccount(lp).mnemonic });
      const receipt = { type: "bergwacht-fast-exit", chainId: CHAIN, rollupId: id, inboxSeq: pv.entries[p.i + 1].seq, l2Tx: key, withdrawalIndex: String(w.index), amount: String(tx.amount), paid: String(pay), payTo: o.body.fastExit.payTo, lp: me, payTx: res.transactionHash };
      const msg = new TextEncoder().encode(JSON.stringify(receipt));
      const sig = pqcSign(pqc.keypair.secretKey, msg);
      const ok = pqcVerify(pqc.keypair.publicKey, msg, sig);
      mkdirSync(EVIDENCE, { recursive: true });
      writeFileSync(path.join(EVIDENCE, `fastexit-${id}-${receipt.inboxSeq}.json`), JSON.stringify({ receipt, mldsa87: bytesToHex(sig), lpPublicKey: bytesToHex(pqc.keypair.publicKey) }, null, 2));
      state.lpPaid[key] = { index: String(w.index), amount: String(tx.amount), paid: String(pay), payTx: res.transactionHash };
      save();
      console.log(`  ${c.g("ok")}  LP paid ${qor(pay)} to ${short(o.body.fastExit.payTo)} now (withdrawal #${w.index} of ${qor(tx.amount)} pending)  ${c.d(EXPLORER + res.transactionHash)}`);
      console.log(c.d(`      ML-DSA-87 receipt from the LP ${ok ? "verifies" : "FAILS"}; exposure now ${qor(openExposure(state.lpPaid))} / ${qor(maxExp)}`));
      log({ kind: "tx", what: `LP pays fast exit ${qor(pay)} (withdrawal #${w.index})`, hash: res.transactionHash });
      paid++;
    }
    if (!paid) console.log(c.d("  no fast exits to pay"));
  },

  // ---------- sequencing and settlement ----------
  // Operator re-executes the inbox from the last accepted batch and submits the next batch;
  // the RDK signs its anchor with ML-DSA-87. Own rollup only: on a shared rollup the host batches.
  async batch() {
    if (shared()) throw new Error("on a shared rollup the host's operator batches; run  bergwacht watch  to follow it");
    const id = rollupId();
    const tx = await connect("operator");
    const parent = (await replayer(id).sync()).ledger;
    await waitBlocks(2);
    const plan = await planQledgerBatch(rest, { chainId: CHAIN, rollupId: id, submitter: tx.address, ledger: parent });
    if (!plan.entries.length) { console.log("inbox is empty: nothing to batch"); return; }
    const sealed = plan.entries.filter((e) => parseInstructionPost(e.payload)).length;
    const l2 = plan.entries.filter((e) => decodeQledgerTx(e.payload)).length;
    check(await tx.submitBatch(plan.input, { fee: "auto" }),
      `batch ${plan.input.batchIndex}: ${plan.entries.length} posts (${l2} L2 txs, ${sealed} sealed instructions), anchor signed with ML-DSA-87`);
    log({ kind: "batch", index: Number(plan.input.batchIndex), honest: true, posts: plan.entries.length, sealed, l2 });
  },

  // A dishonest operator: the same honest plan, one root flipped (stateRoot or withdrawalsRoot). Own rollup only.
  async cheat(...args) {
    if (shared()) throw new Error("cheat needs our own rollup (we cannot submit batches on a shared one)");
    const f = flags(args);
    const lie = String(f.lie ?? "stateRoot");
    if (!LIE_SHAPES[lie]) throw new Error(`usage: bergwacht cheat [--lie stateRoot|withdrawalsRoot]`);
    const id = rollupId();
    const tx = await connect("operator");
    const parent = (await replayer(id).sync()).ledger;
    await waitBlocks(2);
    const plan = await planQledgerBatch(rest, { chainId: CHAIN, rollupId: id, submitter: tx.address, ledger: parent });
    if (!plan.entries.length) throw new Error("inbox is empty: post a payment first (bergwacht pay …)");
    if (lie === "withdrawalsRoot") {
      const wr = plan.input.withdrawalsRoot;
      const bytes = typeof wr === "string" ? hexToBytes(wr) : wr;
      if (!bytes || bytes.length !== 32) throw new Error("withdrawalsRoot lie needs a 32-byte withdrawals root: post a withdrawal first (bergwacht exit …)");
    }
    const lied = applyLieToBatchInput(plan.input, lie);
    check(await tx.submitBatch(lied, { fee: "auto", anchor: "off" }), c.y(`batch ${plan.input.batchIndex}: published with a WRONG ${lie}`));
    log({ kind: "batch", index: Number(plan.input.batchIndex), honest: false, lie });
    console.log(c.d(`  lie: ${LIE_SHAPES[lie]}`));
    console.log(c.d("  the operator's bond is now at stake: anyone may prove the root wrong during the challenge window"));
  },

  async status() {
    const id = rollupId();
    const r = await rest.getRollup(id);
    console.log(c.b(`rollup ${id}`) + `${shared() ? c.cy("  (shared: hosted by another operator)") : ""}  ${r.status.replace("ROLLUP_STATUS_", "").toLowerCase()}, ${r.settlementMode.replace("SETTLEMENT_MODE_", "").toLowerCase()}, challenge window ${r.challengeWindowSec ?? 3600} s`);
    console.log(`  operator ${r.creator}   stake ${qor(r.stakeAmount)}   withdrawals pool ${qor(r.escrowBalance)}`);
    const inbox = await rest.getInbox(id);
    console.log(`  inbox: ${inbox.headSequence} posts, ${inbox.consumedSequence} settled in batches${shared() ? c.d(`  (ours since #${sinceSeq() + 1})`) : ""}`);
    const rp = replayer(id);
    const tip = await rp.sync();
    const all = (await rest.listBatches(id)).sort((x, y) => x.submittedAt - y.submittedAt);
    const show = all.filter((b) => !shared() || b.inboxEnd > sinceSeq()).slice(-8);
    for (const b of show) {
      const v = rp.verdicts.get(batchKey(b));
      const col = isFinal(b.status) ? c.g : isRejected(b.status) ? c.r : c.y;
      const ver = v?.rejected ? "" : v?.valid ? c.g(" ✓ re-executed") : v ? c.r(" ✗ FRAUD") : "";
      console.log(`  batch ${String(b.batchIndex).padStart(4)}  ${col(b.status.replace("BATCH_STATUS_", "").toLowerCase().padEnd(10))} ${String(b.txCount).padStart(3)} posts  inbox ${b.inboxStart}→${b.inboxEnd}  root ${b.stateRoot.slice(0, 12)}…${ver}`);
    }
    if (!all.length) console.log("  no batches yet");
    const pv = await rp.preview();
    console.log(c.b("  L2 balances") + c.d(` (replayed independently, incl. ${pv.entries.length} posts not yet in a batch)`));
    for (const u of USERS) {
      if (!hasAccount(u)) continue;
      const a = pv.ledger.get(l2Keys(u).accountId);
      const linked = pv.links.get(bytesToHex(l2Keys(u).accountId)) === addr(u);
      console.log(`    ${u.padEnd(6)} ${qor(a.balance).padStart(14)}  nonce ${a.nonce}  ${linked ? c.g("wallet linked") : c.y("not linked: bergwacht link")}`);
    }
    const mine = Object.entries(tip.withdrawals).flatMap(([bi, ws]) => ws.filter((w) => ROLES.some((r) => hasAccount(r) && addr(r) === w.recipient)).map((w) => ({ bi, ...w })));
    if (mine.length) console.log(c.b("  our withdrawals") + "  " + mine.map((w) => `#${w.index} ${qor(w.amount)} in batch ${w.bi}`).join(", "));
    const pairing = pairInstructions(pv.entries, { executed: pv.executed, links: pv.links });
    const alerts = inboxAlerts(pairing, pv.entries);
    const lvl = alertLevel(alerts);
    const col = lvl === "ok" ? c.g : lvl === "warn" ? c.y : c.r;
    console.log(c.b("  inbox alerts") + `  ${col(lvl)}`);
    for (const a of alerts.filter((x) => x.level !== "ok" || x.code === "full-coverage" || x.code === "empty")) {
      const tag = a.level === "ok" ? c.g(a.code) : a.level === "warn" ? c.y(a.code) : c.r(a.code);
      console.log(`    ${tag}  ${a.seq != null ? `#${a.seq} ` : ""}${a.message}`);
    }
  },

  // Pay our withdrawals from final batches on QoreChain with Merkle proofs, each from the
  // recipient's own wallet; a second try is refused. Withdrawals come from our own replay.
  async withdraw(onlyIndex) {
    const id = rollupId();
    const rp = replayer(id);
    const tip = await rp.sync();
    const byAddr = Object.fromEntries(ROLES.filter(hasAccount).map((r) => [addr(r), r]));
    const all = (await rest.listBatches(id));
    const status = new Map(all.map((b) => [String(b.batchIndex), b.status]));
    let paid = 0, shown = false;
    for (const [bi, list] of Object.entries(tip.withdrawals)) {
      const ws = list.map((w) => ({ index: BigInt(w.index), recipient: w.recipient, amount: BigInt(w.amount) }));
      for (let i = 0; i < ws.length; i++) {
        const role = byAddr[ws[i].recipient];
        if (!role || (onlyIndex !== undefined && String(ws[i].index) !== String(onlyIndex))) continue;
        if (!isFinal(status.get(bi))) { console.log(c.y(`  withdrawal #${ws[i].index} (${qor(ws[i].amount)} → ${role}) is in batch ${bi}, ${status.get(bi)}: wait for the challenge window`)); continue; }
        const proof = qledgerWithdrawalProof(CHAIN, id, ws, i);
        const input = { rollupId: id, batchIndex: Number(bi), withdrawalIndex: ws[i].index, recipient: ws[i].recipient, denom: "uqor", amount: ws[i].amount, proof };
        const tx = await connect(role);
        const before = BigInt(await rest.getBalance(ws[i].recipient));
        let res;
        try { res = await tx.executeWithdrawal(input, { fee: "auto" }); } catch (e) { res = { code: -1, rawLog: e.message }; }
        if (res.code !== 0) {
          const msg = res.code === -1 ? res.rawLog : decodeRdkTxError({ code: res.code, codespace: res.codespace ?? "", rawLog: res.rawLog }).message;
          console.log(c.d(`  withdrawal #${ws[i].index}: not paid (${String(msg).split("\n")[0].slice(0, 100)})`));
          continue;
        }
        console.log(c.d(`  Merkle proof of withdrawal #${ws[i].index}: ${proof.length} hashes, checked by the chain against batch ${bi}'s withdrawals root`));
        check(res, `${role} withdraws #${ws[i].index}: ${qor(ws[i].amount)} from the rollup to ${short(ws[i].recipient)}`);
        const after = BigInt(await rest.getBalance(ws[i].recipient));
        console.log(`  ${role} on QoreChain: ${qor(before)} → ${c.g(qor(after))} ${c.d("(fee paid from the same account)")}`);
        // If this was an LP front, mark the exposure as collected.
        if (role === "watcher" && state.lpPaid) {
          for (const [k, row] of Object.entries(state.lpPaid)) {
            if (String(row.index) === String(ws[i].index) && !row.collected) {
              row.collected = true;
              row.collectTx = res.transactionHash;
              state.lpPaid[k] = row;
              save();
              console.log(c.d(`  LP exposure released for withdrawal #${ws[i].index}`));
            }
          }
        }
        paid++;
        let doubleSpendRefused = false;
        if (!shown) {
          shown = true;
          try {
            const again = await tx.executeWithdrawal(input, { fee: "auto" });
            doubleSpendRefused = again.code !== 0;
            console.log(again.code === 0 ? c.r("  paid twice (should never happen)") : `  the same withdrawal again: ${c.g("REFUSED")} (${decodeRdkTxError({ code: again.code, codespace: again.codespace ?? "", rawLog: again.rawLog }).message})`);
          } catch (e) {
            doubleSpendRefused = true;
            console.log(`  the same withdrawal again: ${c.g("REFUSED")} by the chain (${e.message.split("\n")[0].slice(0, 120)})`);
          }
        }
        try {
          const batch = all.find((b) => String(b.batchIndex) === String(bi));
          const passport = makeWithdrawPassport({
            chainId: CHAIN, rollupId: id, batchIndex: bi,
            withdrawalsRoot: batch?.withdrawalsRoot ?? "",
            withdrawalIndex: ws[i].index, recipient: ws[i].recipient, amount: ws[i].amount,
            proof, executeTxHash: res.transactionHash, doubleSpendRefused,
          });
          const shape = checkWithdrawPassportShape(passport);
          if (shape.valid) {
            mkdirSync(EVIDENCE, { recursive: true });
            const out = path.join(EVIDENCE, `withdraw-${id}-${ws[i].index}.json`);
            writeFileSync(out, JSON.stringify(passport, null, 2));
            console.log(c.d(`  withdrawal passport → ${path.relative(ROOT, out)}`));
          }
        } catch (e) {
          console.log(c.d(`  withdrawal passport skipped: ${String(e.message ?? e).slice(0, 80)}`));
        }
      }
    }
    if (!paid) console.log(c.d("  nothing paid"));
  },

  // A portable settlement receipt anyone can check against QoreChain; saved to evidence/.
  async receipt(batchArg) {
    const id = rollupId();
    const bi = Number(batchArg ?? (await ourLastFinalBatch(id)));
    const r = await buildSettlementReceipt(rdk, id, bi);
    mkdirSync(EVIDENCE, { recursive: true });
    const out = path.join(EVIDENCE, `receipt-${id}-batch${bi}.json`);
    writeFileSync(out, JSON.stringify(r, null, 2));
    console.log(c.b(`settlement receipt: ${id} batch ${bi}`) + c.d(`  (saved to ${path.relative(ROOT, out)})`));
    console.log(`  state root ${r.stateRoot.slice(0, 24)}…  signed with ${r.algorithm} by ${r.creator.slice(0, 14)}…`);
    const v = await verifySettlementReceipt(r, { client: rdk });
    console.log(`  verified against the chain: ${v.valid ? c.g("VALID") : c.r("NOT VALID")}`);
    for (const [k, ok] of Object.entries(v.checks)) console.log(`    ${ok ? c.g("✓") : c.r("✗")} ${k}`);
    const forged = { ...r, stateRoot: r.stateRoot.slice(0, -1) + (r.stateRoot.endsWith("0") ? "1" : "0") };
    const vf = await verifySettlementReceipt(forged, { client: rdk });
    console.log(`  one hex digit of the root changed: ${vf.valid ? c.r("VALID (should not happen)") : c.g("NOT VALID")}`);
    log({ kind: "receipt", batch: bi, valid: v.valid, forgedValid: vf.valid });
  },

  // Verify any receipt file, trusting nothing in it.
  // If the chain has dropped the batch record, falls back to the multilayer anchor's state root.
  async verify(...args) {
    const f = flags(args);
    const file = f._[0];
    if (!file) throw new Error("usage: bergwacht verify <receipt.json> [--assume-pruned]");
    const { readFileSync } = await import("node:fs");
    const r = JSON.parse(readFileSync(file, "utf8"));
    const v = await verifyReceiptDurable(r, { client: rdk, assumePruned: Boolean(f["assume-pruned"]) });
    console.log(`${path.basename(file)}: ${v.valid ? c.g("VALID") : c.r("NOT VALID")}${v.pruned ? c.d("  (via multilayer anchor; batch record unavailable)") : ""}`);
    for (const [k, ok] of Object.entries(v.checks ?? {})) console.log(`  ${ok ? c.g("✓") : c.r("✗")} ${k}`);
    if (v.prunedReason) console.log(c.d(`  ${v.prunedReason}`));
    if (!v.valid) process.exitCode = 2;
  },

  // ---------- confidentiality ----------
  // The auditor opens every sealed instruction in the inbox and reconciles it with its L2 tx.
  async audit(fromArg, toArg) {
    const id = rollupId();
    const inbox = await rest.getInbox(id);
    const from = Number(fromArg ?? sinceSeq());
    const to = Number(toArg ?? inbox.headSequence);
    // execution context always from where our accounts start; only the requested range is shown
    const all = await entriesBetween(id, Math.min(from, sinceSeq()), to);
    const shown = (x) => all[x.i].seq > from;
    const ctxAll = pairInstructions(all, rangeContext(id, all));
    const entries = all;
    const pairs = ctxAll.pairs.filter(shown), unbound = ctxAll.unbound.filter(shown), bareTxs = ctxAll.bareTxs.filter(shown);
    const me = addr("auditor");
    const ring = kemKeyring("auditor");
    console.log(c.b(`auditor ${me}: inbox posts ${from + 1}..${to} of ${id}`));
    const rows = [];
    for (const p of pairs) {
      let line;
      try {
        let r, lastErr, keyNo = 0;
        for (const [k, kp] of ring.entries()) {
          try { r = openInstruction({ chainId: CHAIN, rollupId: id, post: p.post, member: me, decapsulationKey: kp.secretKey, txBytes: p.txBytes }); keyNo = k; break; } catch (e) { lastErr = e; }
        }
        if (!r) throw lastErr;
        if (keyNo > 0) r.body.memo = `${r.body.memo ?? ""} [opened with rotated-out key #${keyNo}]`.trim();
        const ok = r.valid ? c.g("reconciled") : c.r(`MISMATCH ${JSON.stringify(r.checks)}`);
        const sig = r.signed ? (r.checks.payerSig ? c.g("sig✓") : c.r("sig✗")) : c.d("v1");
        const payee = USERS.includes(r.body.payee) ? r.body.payee : short(r.body.payee);
        line = `  #${String(entries[p.i].seq).padStart(3)}  ${String(r.body.payer).padEnd(4)} → ${String(payee).padEnd(18)} ${qor(r.body.amount).padStart(12)}  ${c.cy(String(r.body.ref).padEnd(14))} ${r.body.memo ? `"${r.body.memo}"` : ""}  ${sig}  ${ok}`;
        rows.push({ seq: entries[p.i].seq, ...r.body, valid: r.valid, signed: r.signed });
      } catch (e) {
        line = `  #${String(entries[p.i].seq).padStart(3)}  ${c.r("cannot open")}: ${e.message.slice(0, 80)}`;
      }
      console.log(line);
    }
    for (const u of unbound) console.log(`  #${String(entries[u.i].seq).padStart(3)}  ${c.y("sealed post not bound")}: ${u.reason}`);
    for (const b of bareTxs) console.log(`  #${String(entries[b.i].seq).padStart(3)}  ${c.y("L2 tx with no sealed instruction")} from ${short(b.poster)}`);
    const bodyByPair = new Map(rows.filter((r) => r.ref != null).map((r) => [r.seq, r]));
    const conflicts = invoiceConflicts({ pairs }, (p) => bodyByPair.get(entries[p.i]?.seq) ?? null, entries);
    for (const x of conflicts) console.log(`  ${c.r("ref-reuse")}  ${x.message}`);
    console.log(c.d(`  ${pairs.length} sealed payments, ${unbound.length} unbound posts, ${bareTxs.length} bare L2 txs${conflicts.length ? `, ${conflicts.length} ref conflicts` : ""}`));
    log({ kind: "audit", pairs: pairs.length, unbound: unbound.length, bare: bareTxs.length, reconciled: rows.filter((r) => r.valid).length, conflicts: conflicts.length });
    return rows;
  },

  // What the public sees: the same inbox, read without any key.
  async peek(fromArg, toArg) {
    const id = rollupId();
    const inbox = await rest.getInbox(id);
    const entries = await entriesBetween(id, Number(fromArg ?? sinceSeq()), Number(toArg ?? inbox.headSequence));
    console.log(c.b(`public view of ${id}: what anyone reading QoreChain sees`));
    for (const e of entries) {
      const s = parseInstructionPost(e.payload);
      const t = decodeQledgerTx(e.payload);
      if (s) console.log(`  #${String(e.seq).padStart(3)}  ${c.cy(s.signed ? "sealed+signed" : "sealed instruction")}  ${e.payload.length} B, ML-KEM-1024 to ${s.members.length} keys, for L2 tx ${short(bytesToHex(s.txHash))}  ${c.d(bytesToHex(e.payload.slice(-24)))}`);
      else if (t) console.log(`  #${String(e.seq).padStart(3)}  L2 tx ${short(bytesToHex(l2TxHash(e.payload)))}  ${qor(t.amount)} ${t.to ? `→ L2 ${short(bytesToHex(t.to))}` : `→ withdraw ${short(t.recipient)}`}  nonce ${t.nonce}`);
      else if (e.poster.startsWith("deposit:")) console.log(`  #${String(e.seq).padStart(3)}  deposit from ${short(e.poster.slice(8))}`);
      else if (isLinkPost(e.payload)) console.log(`  #${String(e.seq).padStart(3)}  link: wallet ${short(e.poster)} ↔ an L2 account (ML-DSA-44)`);
      else console.log(`  #${String(e.seq).padStart(3)}  other post (${e.payload.length} B) — ignored by execution`);
    }
  },

  // Crypto-agility drill: the auditor rotates its ML-KEM-1024 key on chain. New instructions are
  // sealed to the new key (payers read the registry); old ones still open with the archived key;
  // the watchtower flags any payment sealed to the retired key after the rotation.
  async rotate(role = "auditor") {
    if (!["auditor", ...USERS].includes(role)) throw new Error("usage: bergwacht rotate [auditor|ana|ben]");
    const oldFp = bytesToHex(kemKeyFingerprint(kemKeys(role).publicKey));
    rotateKemSeed(role);
    const fresh = kemKeys(role);
    const tx = await connect(role);
    const res = check(await tx.registerKemKey({ publicKey: fresh.publicKey }, { fee: "auto" }), `${role}: ML-KEM-1024 key rotated  ${c.d(`${oldFp.slice(0, 12)}… → ${bytesToHex(kemKeyFingerprint(fresh.publicKey)).slice(0, 12)}…`)}`);
    const on = await rest.getKemKey(addr(role));
    console.log(`  registry now serves ${bytesToHex(kemKeyFingerprint(on.publicKey)).slice(0, 12)}… since block ${on.registeredHeight}; the old key is archived locally for old instructions`);
    state.rotations ??= [];
    state.rotations.push({ role, oldFp, newFp: bytesToHex(kemKeyFingerprint(fresh.publicKey)), height: res.height });
    save();
  },

  // Open ONE payment for a regulator: a ticket with that envelope's content key only.
  // Also writes a *-tampered.json negative control that check-ticket must refuse.
  async disclose(...args) {
    const f = flags(args);
    const seq = Number(f._[0]);
    if (!seq) throw new Error('usage: bergwacht disclose <inbox-seq> [--as auditor|ana|ben] [--note "…"]');
    const id = rollupId();
    const role = f.as ?? "auditor";
    const [e] = await entriesBetween(id, seq - 1, seq);
    const t = makeTicket({ chainId: CHAIN, rollupId: id, seq, payload: e.payload, member: addr(role), decapsulationKey: kemKeys(role).secretKey, issuer: addr(role), note: f.note });
    mkdirSync(EVIDENCE, { recursive: true });
    const out = path.join(EVIDENCE, `ticket-${id}-${seq}.json`);
    writeFileSync(out, JSON.stringify(t, null, 2));
    const bad = { ...t, contentKey: (t.contentKey.startsWith("0") ? "1" : "0") + t.contentKey.slice(1), note: "TAMPERED negative control — must FAIL check-ticket" };
    const outBad = path.join(EVIDENCE, `ticket-${id}-${seq}-tampered.json`);
    writeFileSync(outBad, JSON.stringify(bad, null, 2));
    console.log(c.b(`disclosure ticket for post #${seq}`) + c.d(`  (${path.relative(ROOT, out)})`));
    console.log(`  issued by ${role}; opens this one payment only: content key ${short(t.contentKey)}, no ML-KEM secret key leaves ${role}`);
    console.log(c.d(`  hand it over; anyone checks it with: bergwacht check-ticket ${path.relative(ROOT, out)}`));
    console.log(c.d(`  negative control: bergwacht check-ticket ${path.relative(ROOT, outBad)}  (must be NOT VALID)`));
    log({ kind: "ticket", seq, by: role });
  },

  // Check a disclosure ticket against QoreChain, trusting nothing in it but the key.
  async "check-ticket"(file) {
    if (!file) throw new Error("usage: bergwacht check-ticket <ticket.json>");
    const { readFileSync } = await import("node:fs");
    const t = JSON.parse(readFileSync(file, "utf8"));
    const [sealedEntry, nextEntry] = await entriesBetween(t.rollupId, t.seq - 1, t.seq + 1);
    const r = checkTicket(t, sealedEntry, nextEntry);
    console.log(c.b(`ticket for ${t.rollupId} post #${t.seq}: ${r.valid ? c.g("VALID") : c.r("NOT VALID")}`));
    for (const [k, ok] of Object.entries(r.checks)) console.log(`  ${ok ? c.g("✓") : c.r("✗")} ${k}`);
    if (r.body) {
      console.log(c.b("  disclosed:") + ` ${r.body.ref || "no ref"} · ${r.body.payer} → ${r.body.payee} · ${qor(r.body.amount)} (${r.body.kind})`);
      if (r.body.memo) console.log(`  “${r.body.memo}”`);
      console.log(c.d(`  sealed to: ${r.recipients.map(short).join(", ")}; every other payment stays sealed`));
    }
    if (!r.valid) process.exitCode = 2;
  },

  // Finality ladder for sealed payments: determined → settled / disputed.
  async finality(fromArg, toArg) {
    const id = rollupId();
    const inbox = await rest.getInbox(id);
    const from = Number(fromArg ?? sinceSeq());
    const to = Number(toArg ?? inbox.headSequence);
    const all = await entriesBetween(id, Math.min(from, sinceSeq()), to);
    const pairing = pairInstructions(all, rangeContext(id, all));
    const batches = await rest.listBatches(id);
    const tip = await replayer(id).sync().catch(() => ({ verdicts: new Map() }));
    const { rows, counts } = paymentFinality(pairing, all, batches, tip.verdicts);
    const shown = rows.filter((r) => Number(r.seq) > from);
    console.log(c.b(`payment finality on ${id}`) + c.d(`  posts ${from + 1}..${to}`));
    for (const r of shown) {
      const label = r.status.padEnd(10);
      const tag = r.status === "settled" ? c.g(label) : r.status === "disputed" || r.status === "unbound" ? c.r(label) : c.cy(label);
      console.log(`  #${String(r.seq).padStart(3)}  ${tag}  ${r.reason ?? (r.batchIndex != null ? `batch ${r.batchIndex}` : "not in a batch yet")}${r.sameL1Tx ? c.d("  same-L1-tx") : ""}`);
    }
    console.log(c.d(`  ${counts.settled ?? 0} settled · ${counts.determined ?? 0} determined · ${counts.disputed ?? 0} disputed · ${counts.unbound ?? 0} unbound`));
    mkdirSync(EVIDENCE, { recursive: true });
    writeFileSync(path.join(EVIDENCE, `finality-${id}.json`), JSON.stringify({ rollupId: id, from, to, counts, rows: shown }, null, 2));
  },

  // Prove a sealed post sits in a final batch (any sealed instruction).
  async "data-receipt"(seqArg) {
    const seq = Number(seqArg);
    if (!seq) throw new Error("usage: bergwacht data-receipt <inbox-seq>");
    const id = rollupId();
    const batches = (await rest.listBatches(id)).filter((b) => isFinal(b.status) && seq > Number(b.inboxStart) && seq <= Number(b.inboxEnd));
    if (!batches.length) throw new Error(`post #${seq} is not in a final batch yet`);
    const batch = batches.sort((a, b) => Number(b.submittedAt) - Number(a.submittedAt))[0];
    const entries = await batchEntries(id, batch);
    const receipt = makeDataReceipt({ chainId: CHAIN, rollupId: id, seq, entries, batch });
    mkdirSync(EVIDENCE, { recursive: true });
    const out = path.join(EVIDENCE, `data-receipt-${id}-${seq}.json`);
    writeFileSync(out, JSON.stringify(receipt, null, 2));
    const sealed = entries.find((e) => Number(e.seq) === seq);
    const next = entries.find((e) => Number(e.seq) === seq + 1);
    const offline = checkDataReceiptOffline(receipt, sealed.payload, next?.payload);
    console.log(c.b(`data receipt for post #${seq}`) + c.d(`  (${path.relative(ROOT, out)})`));
    console.log(`  in final batch ${batch.batchIndex}; L2 ${short(receipt.l2Tx)}; ${receipt.sameL1Tx ? c.g("same L1 tx as payment") : c.y("L1 tx linkage unknown/missing")}`);
    console.log(`  offline checks: ${offline.valid ? c.g("VALID") : c.r("NOT VALID")}`);
    for (const [k, ok] of Object.entries(offline.checks)) console.log(`    ${ok ? c.g("✓") : c.r("✗")} ${k}`);
    if (!offline.valid) process.exitCode = 2;
  },

  // Q-Day drill: assume secp256k1 is broken and Mallory holds Ana's classical key.
  // --twin: also show the classical EVM settlement twin accepting an invented root (offline).
  async qday(...args) {
    const f = flags(args);
    const ana = loadAccount("ana");
    const id = state.rollupId;
    console.log(c.r(c.b("▸ Q-Day: secp256k1 is broken. Mallory recovered Ana's classical private key.")));
    const classical = await signerFromEnv({ QORE_MNEMONIC: ana.mnemonic });
    const [acc] = await classical.getAccounts();
    const mallory = await SigningStargateClient.connectWithSigner(rdk.network.endpoints.rpc, classical, { registry: createRdkRegistry(), gasPrice: GasPrice.fromString("0.15uqor") });
    const before = await rest.getBalance(acc.address);
    const fee = { amount: [{ denom: "uqor", amount: "60000" }], gas: "600000" };
    const tries = [
      ["drain Ana's wallet: send 2 QOR to Mallory", [{ typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: { fromAddress: acc.address, toAddress: addr("watcher"), amount: [{ denom: "uqor", amount: "2000000" }] } }]],
    ];
    if (id) {
      const fake = signQledgerTx({ chainId: CHAIN, rollupId: id, ...qledgerKeypairFromSeed(new Uint8Array(32).fill(7)), nonce: 0, to: l2Keys("ben").accountId, amount: 1 });
      tries.push([`post to the rollup inbox as Ana (${id})`, [postRollupDataMsg({ poster: acc.address, rollupId: id, data: encodeQledgerTx(fake) })]]);
    }
    const results = [];
    for (const [what, msgs] of tries) {
      try {
        const r = await mallory.signAndBroadcast(acc.address, msgs, fee, "q-day drill");
        console.log(r.code === 0 ? c.r(`  ✗ ${what}: ACCEPTED (should never happen)`) : `  ${c.g("✓ refused")}  ${what}: code ${r.code} ${r.rawLog?.slice(0, 120)}`);
        results.push({ what, refused: r.code !== 0 });
      } catch (e) {
        const m = /Log: (.*)$/.exec(e.message)?.[1] ?? e.message;
        console.log(`  ${c.g("✓ refused")}  ${what}`);
        console.log(c.d(`      chain: ${m.slice(0, 170)}`));
        results.push({ what, refused: true, reason: m.slice(0, 200) });
      }
    }
    const after = await rest.getBalance(acc.address);
    console.log(`  Ana's balance: ${qor(before)} → ${qor(after)} ${before === after ? c.g("(untouched, not even a fee)") : ""}`);
    // Inside the rollup: L2 accounts are ML-DSA-44 only; a classical key cannot sign for them at all.
    const forged = signQledgerTx({ chainId: CHAIN, rollupId: id ?? "x", ...qledgerKeypairFromSeed(new Uint8Array(32).fill(9)), nonce: 0, to: l2Keys("ben").accountId, amount: 1 });
    const stolen = { ...forged, publicKey: l2Keys("ana").publicKey };
    console.log(`  ${c.g("✓")} inside the rollup: a transfer from Ana's L2 account without her ML-DSA-44 key verifies: ${verifyQledgerTx(stolen, CHAIN, id ?? "x") ? c.r("yes") : c.g("no")}; execution skips it`);
    console.log(c.d("  Ana's sealed instructions stay sealed too: they use ML-KEM-1024, not the classical key."));
    if (f.twin != null) {
      const { keccak256, encodeAbiParameters, toBytes, hashMessage } = await import("viem");
      const { privateKeyToAccount, generatePrivateKey } = await import("viem/accounts");
      const pk = generatePrivateKey();
      const acct = privateKeyToAccount(pk);
      const contract = "0x000000000000000000000000000000000000bEEF";
      const fakeRoot = keccak256(toBytes("invented-batch-root-qday"));
      const typehash = keccak256(toBytes("BergwachtClassicalAttest(v1)"));
      const inner = keccak256(encodeAbiParameters(
        [{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "address" }, { type: "bytes32" }, { type: "uint64" }, { type: "bytes32" }],
        [typehash, 9800n, contract, acct.address, keccak256(toBytes("bergwacht")), 7n, fakeRoot],
      ));
      const digest = hashMessage({ raw: inner });
      const sig = await acct.sign({ hash: digest });
      console.log(c.r(c.b("▸ Classical EVM twin (demo):")));
      console.log(`  ${c.r("✗")} secp256k1 attests invented root ${short(fakeRoot)} with sig ${short(sig)} — ClassicalSettlement would accept`);
      console.log(`  ${c.r("✗")} ClassicalExit.front would *pay liquidity* on the same classical signature scheme`);
      console.log(`  ${c.g("✓")} BergwachtSettlement + BergwachtExitVault use pqcVerify only (npm run cbom)`);
      results.push({ what: "classical twin invented root + paying exit twin", refused: false, twinAccepted: true });
    }
    log({ kind: "qday", results, balanceUntouched: before === after, twin: f.twin != null });
  },

  // ---------- EVM: BergwachtSettlement ----------
  // Fund the unified EVM account, register its ML-DSA-87 key (proof of possession), show its window.
  async "evm-setup"(amount = "10") {
    const acc = await settler();
    console.log(c.b(`EVM settler ${acc.evm}  (${acc.cosmos})`));
    const have = BigInt(await rest.getBalance(acc.cosmos).catch(() => "0"));
    if (have < 3_000_000n) {
      const w = await wallet("operator");
      const res = await w.bankSend(acc.cosmos, [{ denom: "uqor", amount: String(toUqor(amount)) }], { fee: "auto" });
      console.log(`  ${c.g("ok")}  operator → settler ${amount} QOR  ${c.d(EXPLORER + res.transactionHash)}`);
      log({ kind: "tx", what: `operator → EVM settler ${amount} QOR`, hash: res.transactionHash });
      await waitBlocks(2);
    } else console.log(`  balance ${qor(have)}`);
    const h = await registerPqc(acc);
    console.log(h ? `  ${c.g("ok")}  ML-DSA-87 key registered with proof of possession  ${c.d(EXPLORER + h)}` : "  ML-DSA-87 key already registered");
    if (h) log({ kind: "tx", what: "EVM settler registers its ML-DSA-87 key (proof of possession)", hash: h });
    const w = await windowStatus(acc);
    console.log(`  EVM window: ${w.found ? (w.live ? c.g("live") : "closed") : "none"}`);
  },

  // Deploy through a short window opened by a hybrid-signed native tx.
  async deploy() {
    const acc = await settler();
    if (acc.contract) { console.log(`already deployed: ${acc.contract}`); return; }
    const art = ARTIFACT();
    const h = await openWindow(acc, { blocks: 300, maxTxs: 1, maxValueUqor: 800_000 });
    console.log(`  ${c.g("ok")}  EVM window opened (300 blocks, 1 tx, 0.8 QOR incl. fees), hybrid-signed  ${c.d(EXPLORER + h)}`);
    log({ kind: "tx", what: "open EVM window for the deploy (hybrid-signed, 1 tx)", hash: h });
    await waitBlocks(3);
    const wc = walletFor(acc);
    const hash = await wc.deployContract({ abi: art.abi, bytecode: art.bytecode, args: [CHAIN] });
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error(`deploy reverted: ${hash}`);
    saveSettler({ contract: rc.contractAddress, deployTx: hash });
    console.log(`  ${c.g("ok")}  BergwachtSettlement deployed at ${c.b(rc.contractAddress)}  ${c.d(`evm tx ${hash}`)}`);
    log({ kind: "evm", what: "deploy BergwachtSettlement", hash, contract: rc.contractAddress });
  },

  // Deploy BergwachtExitVault: CREATE2 exits + ML-DSA-87 quorum (default: watcher alone, fee 50 bps).
  async "deploy-exit"(...args) {
    const f = flags(args);
    const acc = await settler();
    if (acc.exitVault) { console.log(`exit vault already deployed: ${acc.exitVault}`); return; }
    const id = rollupId();
    const art = ARTIFACT_EXIT();
    // Settler is LP; solo quorum = settler unless --quorum 0x…,0x…
    let members = [acc.evm];
    if (f.quorum) members = String(f.quorum).split(",").map((s) => s.trim());
    const threshold = Number(f.threshold ?? 1);
    const feeBps = Number(f["fee-bps"] ?? 50);
    const h = await openWindow(acc, { blocks: 300, maxTxs: 1, maxValueUqor: 2_000_000 });
    console.log(`  ${c.g("ok")}  EVM window for exit vault  ${c.d(EXPLORER + h)}`);
    await waitBlocks(3);
    const wc = walletFor(acc);
    const hash = await wc.deployContract({
      abi: art.abi, bytecode: art.bytecode,
      args: [CHAIN, id, members, BigInt(threshold), acc.evm, feeBps],
      value: f.fund != null ? BigInt(Math.round(Number(f.fund) * 1e18)) : 0n,
    });
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error(`exit vault deploy reverted: ${hash}`);
    saveSettler({ exitVault: rc.contractAddress, exitVaultTx: hash, exitVaultRollup: id });
    console.log(`  ${c.g("ok")}  BergwachtExitVault at ${c.b(rc.contractAddress)}  quorum ${members.length} thr=${threshold} fee=${feeBps}bps  ${c.d(`evm ${hash}`)}`);
    console.log(c.d(`  next: bergwacht exit-address <user|0x> → L2 withdraw to CREATE2 → watch posts attest → bergwacht front`));
    log({ kind: "evm", what: "deploy BergwachtExitVault", hash, contract: rc.contractAddress });
  },

  // Call vault.front from inbox attestations (Anyone). Requires deployed vault + quorum posts.
  async front(...args) {
    const f = flags(args);
    const acc = await settler();
    if (!acc.exitVault) throw new Error("deploy first: bergwacht deploy-exit");
    const id = rollupId();
    const art = ARTIFACT_EXIT();
    const bi = Number(f.batch ?? f._[0]);
    const wi = Number(f.index ?? f._[1]);
    const payoutArg = f.payout ?? f._[2];
    if (!Number.isFinite(bi) || !Number.isFinite(wi) || !payoutArg) {
      throw new Error("usage: bergwacht front --batch N --index I --payout <user|0x> [--deadline unix]");
    }
    const payout = String(payoutArg).startsWith("0x") ? payoutArg : qorToEvm(addr(payoutArg));
    const exitAddr = await publicClient.readContract({ address: acc.exitVault, abi: art.abi, functionName: "exitAddressOf", args: [payout] });
    const tip = await replayer(id).sync();
    const batch = (await rest.listBatches(id)).find((b) => Number(b.batchIndex) === bi);
    if (!batch) throw new Error(`batch ${bi} not found`);
    const ws = tip.withdrawals?.[String(bi)] ?? [];
    const w = ws.find((x) => Number(x.index) === wi);
    if (!w) throw new Error(`withdrawal #${wi} not in our replay of batch ${bi}`);
    const deadline = Number(f.deadline ?? Math.floor(Date.now() / 1000) + 3600);
    const claim = {
      batchIndex: bi,
      stateRoot: batch.stateRoot,
      withdrawalIndex: wi,
      amountUqor: BigInt(w.amount),
      exitAddress: String(exitAddr).slice(2).toLowerCase(),
      deadline,
      chainId: CHAIN,
      rollupId: id,
    };
    const inbox = await rest.getInbox(id);
    const entries = await entriesBetween(id, 0, inbox.headSequence);
    const collected = collectExitQuorum(entries, { vault: acc.exitVault, claim, chainId: CHAIN, rollupId: id });
    const quorum = await publicClient.readContract({ address: acc.exitVault, abi: art.abi, functionName: "quorum" });
    const { exit, signers, sigs } = buildFrontArgs(quorum, collected, payout);
    const idHex = await exitIdOf(bi, batch.stateRoot, wi);
    const fronted = new Set();
    assertNotAlreadyFronted(fronted, idHex);
    await publicClient.simulateContract({
      address: acc.exitVault, abi: art.abi, functionName: "front",
      args: [exit, signers, sigs.map((s) => `0x${bytesToHex(s)}`)], account: acc.evm,
    });
    console.log(`  ${c.g("✓")} eth_call front ok (quorum ${signers.length}) exitId ${short(idHex)}`);
    try {
      assertNotAlreadyFronted(fronted, idHex);
      console.log(c.r("  double-front local gate failed to refuse"));
    } catch (e) {
      if (e.code === "AlreadyFronted") console.log(`  ${c.g("✓")} second front refused offline (AlreadyFronted)`);
      else throw e;
    }
    if (f.broadcast == null && f.send == null) {
      console.log(c.d("  dry-run only; pass --broadcast to open a window and send front"));
      return;
    }
    const h = await openWindow(acc, { blocks: 200, maxTxs: 1, maxValueUqor: 500_000, allowedTargets: [acc.exitVault] });
    console.log(`  ${c.g("ok")}  scoped EVM window  ${c.d(EXPLORER + h)}`);
    await waitBlocks(2);
    const hash = await walletFor(acc).writeContract({
      address: acc.exitVault, abi: art.abi, functionName: "front",
      args: [exit, signers, sigs.map((s) => `0x${bytesToHex(s)}`)], gas: 1_200_000n,
    });
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error(`front reverted: ${hash}`);
    console.log(`  ${c.g("ok")}  vault.front paid payout ${short(payout)}  ${c.d(`evm ${hash}`)}`);
    log({ kind: "evm", what: `front batch ${bi} withdraw #${wi}`, hash, contract: acc.exitVault });
  },

  async "exit-address"(user = "ana") {
    const acc = await settler();
    if (!acc.exitVault) throw new Error("deploy first: bergwacht deploy-exit");
    if (!USERS.includes(user) && !String(user).startsWith("0x")) throw new Error("usage: bergwacht exit-address <user|0x…>");
    const payout = String(user).startsWith("0x") ? user : qorToEvm(addr(user));
    const art = ARTIFACT_EXIT();
    const onchain = await publicClient.readContract({
      address: acc.exitVault, abi: art.abi, functionName: "exitAddressOf", args: [payout],
    });
    console.log(`  payout ${payout}`);
    console.log(`  CREATE2 exit ${c.b(onchain)}  (use as L2 withdrawal recipient; vault ${short(acc.exitVault)})`);
    return onchain;
  },

  // Attest the anchor of a batch on the EVM: pqcKeyStatus + pqcVerify inside the contract.
  async settle(batchArg) {
    const id = rollupId();
    const acc = await settler();
    if (!acc.contract) throw new Error("deploy first: bergwacht deploy");
    const art = ARTIFACT();
    const bi = Number(batchArg ?? (await ourLastFinalBatch(id)));
    const r = await buildSettlementReceipt(rdk, id, bi);
    const creatorEvm = qorToEvm(r.creator);
    const args = [creatorEvm, r.layerId, BigInt(r.layerHeight), `0x${r.stateRoot}`, `0x${r.validatorSetHash ?? ""}`, BigInt(r.transactionCount), `0x${r.pqcSignature}`];
    // dry run first: the contract checks the ML-DSA-87 signature in an eth_call, for free
    await publicClient.simulateContract({ address: acc.contract, abi: art.abi, functionName: "attest", args, account: acc.evm });
    console.log(`  ${c.g("✓")} eth_call: the contract accepts batch ${bi}'s anchor (ML-DSA-87 via pqcVerify, key via pqcKeyStatus)`);
    const forged = [...args]; forged[3] = `0x${r.stateRoot.slice(0, -1)}${r.stateRoot.endsWith("0") ? "1" : "0"}`;
    try { await publicClient.simulateContract({ address: acc.contract, abi: art.abi, functionName: "attest", args: forged, account: acc.evm }); console.log(c.r("  forged root accepted (should not happen)")); }
    catch (e) { console.log(`  ${c.g("✓")} the same anchor with one hex digit of the root changed: ${c.g("REVERTED")} (${e.shortMessage ?? "BadAnchorSignature"})`); }
    const h = await openWindow(acc, { blocks: 300, maxTxs: 2, maxValueUqor: 1_600_000, allowedTargets: [acc.contract] });
    console.log(`  ${c.g("ok")}  scoped EVM window: only ${short(acc.contract)}, 2 txs  ${c.d(EXPLORER + h)}`);
    log({ kind: "tx", what: `open scoped EVM window (only ${acc.contract}, 2 txs)`, hash: h });
    await waitBlocks(3);
    const hash = await walletFor(acc).writeContract({ address: acc.contract, abi: art.abi, functionName: "attest", args, gas: 1_500_000n });
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error(`attest reverted: ${hash}`);
    console.log(`  ${c.g("ok")}  ${id} batch ${bi} settled on the EVM: root ${short(r.stateRoot)}  ${c.d(`evm tx ${hash}, gas ${rc.gasUsed}`)}`);
    log({ kind: "evm", what: `attest ${id} batch ${bi}`, hash, gas: String(rc.gasUsed) });
    state.evmSettled = { batch: bi, creator: creatorEvm, layerId: r.layerId, root: r.stateRoot };
    save();
  },

  // Prove an L2 balance to the contract: a qledger-v1 witness against the attested root.
  async prove(user = "ben", atLeastArg) {
    const id = rollupId();
    const acc = await settler();
    if (!acc.contract || !state.evmSettled) throw new Error("run  bergwacht deploy  and  bergwacht settle  first");
    const art = ARTIFACT();
    const { batch, creator, layerId, root } = state.evmSettled;
    const tip = await replayer(id).sync();
    const ledger = tip.ledgerAt.get(batch);
    if (!ledger) throw new Error(`no replayed state for batch ${batch}`);
    if (bytesToHex(ledger.root()) !== root.toLowerCase()) throw new Error("our replayed root differs from the attested one");
    const k = l2Keys(user);
    const w = ledger.witness(k.accountId);
    const atLeast = BigInt(atLeastArg ? toUqor(atLeastArg) : w.balance);
    const args = [creator, layerId, BigInt(batch), `0x${bytesToHex(w.id)}`, w.balance, w.nonce, `0x${bytesToHex(w.bitmap)}`, w.siblings.map((x) => `0x${bytesToHex(x)}`), atLeast];
    const calc = await publicClient.readContract({ address: acc.contract, abi: art.abi, functionName: "accountRoot", args: [args[3], w.balance, w.nonce, args[6], args[7]] });
    console.log(`  contract recomputes the state root from ${user}'s witness (${w.siblings.length} siblings, SHA-256 depth 256): ${calc.slice(2) === root.toLowerCase() ? c.g("matches the attested root") : c.r("MISMATCH")}`);
    const bad = [...args]; bad[4] = w.balance + 1_000_000n;
    try { await publicClient.simulateContract({ address: acc.contract, abi: art.abi, functionName: "proveBalance", args: bad, account: acc.evm }); console.log(c.r("  inflated balance accepted (should not happen)")); }
    catch { console.log(`  ${c.g("✓")} claiming 1 QOR more than ${user} has: ${c.g("REVERTED")}`); }
    const hash = await walletFor(acc).writeContract({ address: acc.contract, abi: art.abi, functionName: "proveBalance", args, gas: 1_500_000n });
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error(`proveBalance reverted: ${hash}`);
    console.log(`  ${c.g("ok")}  proven on the EVM: ${user} held ${qor(w.balance)} (≥ ${qor(atLeast)}) in ${id} batch ${batch}  ${c.d(`evm tx ${hash}, gas ${rc.gasUsed}`)}`);
    log({ kind: "evm", what: `proveBalance ${user} ≥ ${atLeast}`, hash, gas: String(rc.gasUsed) });
  },

  // Network health board: re-execute every active based qledger-v1 rollup on the testnet.
  async board(...args) {
    const f = flags(args);
    const maxPosts = Number(f["max-posts"] ?? 6000);
    const tip = await rest.getLatestHeight();
    const all = (await rest.listRollups()).filter((r) => String(r.status).toUpperCase().includes("ACTIVE"));
    const rows = [];
    console.log(c.b(`Bergwacht network board: ${all.length} active rollups, our watchtower re-executes each one`));
    for (const r of all) {
      const row = { rollup: r.rollupId };
      try {
        const inbox = await rest.getInbox(r.rollupId).catch(() => null);
        if (!inbox || inbox.sequencing !== "based") { row.note = "not based (zk/private): skipped"; rows.push(row); continue; }
        row.posts = inbox.headSequence; row.lag = inbox.headSequence - inbox.consumedSequence;
        if (inbox.headSequence > maxPosts) { row.note = `>${maxPosts} posts: skipped (use --max-posts)`; rows.push(row); continue; }
        const rp = new Replayer(r.rollupId);
        let verified = 0, fraud = 0, rejected = 0;
        await rp.sync({ onBatch: (b, v, fresh) => { if (!fresh) return; if (v.rejected) rejected++; else if (v.valid) verified++; else fraud++; } });
        const bs = await rest.listBatches(r.rollupId);
        const last = bs.reduce((m, b) => Math.max(m, b.submittedAt), 0);
        Object.assign(row, { batches: bs.length, verified: verified + (rp.final.lastSubmittedAt >= 0 ? 0 : 0), fraud, rejected, lastBatchAgo: last ? tip - last : null, ok: fraud === 0 });
        // batches already in the persisted final snapshot were verified in an earlier run
        row.verified = bs.filter((b) => !isRejected(b.status)).length - fraud;
      } catch (e) {
        row.note = /no longer holds/.test(e.message) ? "history pruned by the node: cannot re-execute from genesis" : e.message.slice(0, 80);
      }
      rows.push(row);
      const st = row.note ? c.d(row.note) : row.fraud ? c.r(`${row.fraud} FRAUD`) : c.g(`${row.verified} batches re-executed, all roots match`);
      console.log(`  ${r.rollupId.padEnd(24)} ${String(row.posts ?? "").padStart(6)} posts  lag ${String(row.lag ?? "").padStart(4)}  ${st}`);
    }
    mkdirSync(EVIDENCE, { recursive: true });
    const anonRows = anonymizeBoardRows(rows);
    writeFileSync(path.join(EVIDENCE, "network-board.json"), JSON.stringify({ at: new Date().toISOString(), height: tip, rows: anonRows }, null, 2));
    const checked = rows.filter((x) => x.verified !== undefined);
    console.log(c.d(`  ${checked.length} rollups re-executed, ${checked.reduce((n, x) => n + x.verified, 0)} batches verified, ${checked.reduce((n, x) => n + (x.fraud ?? 0), 0)} fraudulent; saved evidence/network-board.json (peer ids anonymized)`));
    log({ kind: "board", rollups: checked.length, batches: checked.reduce((n, x) => n + x.verified, 0), fraud: checked.reduce((n, x) => n + (x.fraud ?? 0), 0) });
  },

  // Write evidence/ONCHAIN.md from the event log: every transaction this machine sent, with links.
  async evidence() {
    const { readFileSync, existsSync } = await import("node:fs");
    const { LOG_FILE } = await import("../src/lib.mjs");
    const evs = existsSync(LOG_FILE()) ? readFileSync(LOG_FILE(), "utf8").trim().split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
    const acc = await settler().catch(() => null);
    const rows = [];
    for (const e of evs) {
      if (e.kind === "tx" && e.hash) rows.push(`| ${e.t.slice(0, 16).replace("T", " ")} | ${e.what} | [${e.hash.slice(0, 10)}…](${EXPLORER}${e.hash}) |`);
      if (e.kind === "evm" && e.hash) rows.push(`| ${e.t.slice(0, 16).replace("T", " ")} | EVM: ${e.what}${e.gas ? ` (gas ${e.gas})` : ""} | \`${e.hash.slice(0, 18)}…\` |`);
      if (e.kind === "qday") rows.push(`| ${e.t.slice(0, 16).replace("T", " ")} | Q-Day drill: ${e.results.map((r) => `${r.what}: ${r.refused ? "refused" : "ACCEPTED"}`).join("; ")}; balance untouched: ${e.balanceUntouched} | – |`);
      if (e.kind === "challenge") {
        const link = e.hash ? `[${e.hash.slice(0, 10)}…](${EXPLORER}${e.hash})` : (e.by ? `– (${e.by})` : "–");
        rows.push(`| ${e.t.slice(0, 16).replace("T", " ")} | watchtower challenge on batch ${e.index} (reward ${qor(e.reward)}) | ${link} |`);
      }
    }
    const accounts = ROLES.filter(hasAccount).map((r) => `| ${r} | \`${addr(r)}\` |`);
    if (acc) accounts.push(`| settler (EVM, unified) | \`${acc.cosmos}\` / \`${acc.evm}\` |`);
    const md = `# On-chain evidence (testnet \`qorechain-diana\`)

Generated by \`bergwacht evidence\` from the local event log. Every native transaction is hybrid-signed
(secp256k1 + ML-DSA-87). Explorer: https://explore.qore.network (Testnet).
${state.rollupId ? `\nRollup: \`${state.rollupId}\`${state.shared ? ` (shared host; our posts start after inbox #${sinceSeq()})` : ""}.` : ""}
${acc?.contract ? `\nBergwachtSettlement (EVM): \`${acc.contract}\`, deploy tx \`${acc.file.deployTx}\`.` : ""}

## Accounts

| Role | Address |
|---|---|
${accounts.join("\n")}

## Transactions

| When (UTC) | What | Tx |
|---|---|---|
${rows.join("\n")}

## Verify yourself

\`\`\`sh
node bin/bergwacht.mjs verify evidence/receipt-*.json         # settlement receipts against the chain
node bin/bergwacht.mjs check-ticket evidence/ticket-*.json    # disclosure tickets against the chain
npm run judge                                                   # six Protocol Builders checks, no key
npm run redteam                                                 # offline attack table (redteam/RESULTS.md)
BERGWACHT_ROLLUP=${state.rollupId ?? "<rollup>"} node bin/bergwacht.mjs watch --once   # re-execute every batch yourself
\`\`\`
`;
    mkdirSync(EVIDENCE, { recursive: true });
    writeFileSync(path.join(EVIDENCE, "ONCHAIN.md"), md);
    console.log(`evidence/ONCHAIN.md: ${rows.length} entries`);
  },

  // ---------- watchtower ----------
  // Runs all day as the watcher account: for every new batch it (1) re-executes the inbox with the
  // chain's own rule and challenges a wrong root with a fraud proof, and (2) checks that every L2
  // payment carries a sealed instruction bound to it and addressed to the auditor's on-chain key.
  async watch(...args) {
    const f = flags(args);
    const id = rollupId();
    const tx = await connect("watcher");
    const rp = replayer(id);
    const auditorKey = hasAccount("auditor") ? await rest.getKemKey(addr("auditor")).catch(() => undefined) : undefined;
    const auditorFp = auditorKey ? bytesToHex(kemKeyFingerprint(auditorKey.publicKey)) : undefined;
    const quiet = Boolean(f.quiet);
    const takeover = f.takeover != null;
    // --takeover: host operator also submits honest batches when the inbox has new posts
    // (standby sequencing for guests on a based rollup). Guests on `use <id>` stay shared and cannot takeover.
    if (takeover && shared()) {
      console.log(c.y("  --takeover ignored: this machine is a guest on a shared rollup; the host must run watch --takeover"));
    }
    console.log(c.b(`watchtower ${tx.address} on ${id}`) + c.d(`  (independent re-execution every ${f.interval ?? 4}s${takeover && !shared() ? "; takeover: will submitBatches" : ""}; Ctrl-C to stop)`));
    log({ kind: "watch-start", watcher: tx.address, rollup: id, takeover: takeover && !shared() });
    const clock = createChallengeClock();
    /** @type {Map<string, { index: number, status: string, proofHex?: string, deadline?: number, field?: string, honest?: string, claimed?: string }>} */
    const openFraud = new Map();
    const tracker = createChallengeTracker({
      send: async (batchIndex, proofHex) => {
        const before = BigInt(await rest.getBalance(tx.address));
        const ckey = [...openFraud.entries()].find(([, row]) => row.index === batchIndex)?.[0];
        if (ckey) clock.broadcast(ckey);
        try {
          const res = await tx.challengeBatch({
            rollupId: id, batchIndex: BigInt(batchIndex), proof: hexToBytes(proofHex),
          }, { fee: "auto" });
          if (ckey) clock.included(ckey);
          const after = BigInt(await rest.getBalance(tx.address));
          const timing = ckey ? clock.rows.get(ckey) : undefined;
          check(res, `challenge batch ${batchIndex}: the chain re-executes it`);
          console.log(`    operator bond slashed (half burned, half to us); watchtower ${qor(before)} → ${c.g(qor(after))}`);
          if (timing?.msDetectToBroadcast != null) {
            console.log(c.d(`    challenge clock: detect→broadcast ${timing.msDetectToBroadcast} ms` +
              (timing.msDetectToInclude != null ? `, detect→done ${timing.msDetectToInclude} ms` : "")));
          }
          log({
            kind: "challenge", index: batchIndex, reward: String(after - before),
            hash: res.transactionHash, msDetectToBroadcast: timing?.msDetectToBroadcast,
            msDetectToInclude: timing?.msDetectToInclude,
          });
          return { hash: res.transactionHash, code: res.code ?? 0, height: res.height };
        } catch (e) {
          const nb = await rest.getBatch(id, batchIndex).catch(() => null);
          if (nb && isRejected(nb.status)) {
            console.log(c.g(`    already rejected: another watchtower proved batch ${batchIndex} first`));
            log({ kind: "challenge", index: batchIndex, reward: "0", by: "another watchtower" });
            return { fatal: "already rejected" };
          }
          console.log(c.r(`    challenge failed: ${String(e.message ?? e).slice(0, 200)}`));
          return { error: String(e.message ?? e).slice(0, 300) };
        }
      },
      lookupTx: async (hash) => {
        try {
          const txr = await rdk.getTx?.(hash);
          if (!txr) return null;
          return { code: txr.code ?? 0, height: txr.height };
        } catch { return null; }
      },
    });
    const onBatch = async (b, v, fresh) => {
      const tag = `batch ${b.batchIndex}`;
      if (v.rejected) {
        console.log(`  ${tag}: ${c.r(b.status)}`);
        log({ kind: "batch-status", index: b.batchIndex, status: b.status });
        openFraud.delete(`${id}:${b.batchIndex}@${b.submittedAt}`);
        return;
      }
      if (!fresh) {
        console.log(`  ${tag} is now ${isFinal(b.status) ? c.g(b.status) : b.status}`);
        log({ kind: "batch-status", index: b.batchIndex, status: b.status });
        return;
      }
      if (v.valid) {
        const ours = v.entries.filter((e) => ROLES.some((r) => hasAccount(r) && e.poster.replace(/^deposit:/, "") === addr(r))).length;
        if (!quiet || ours) console.log(`  ${tag}: ${v.entries.length} posts re-executed, root ${short(b.stateRoot)} ${c.g("matches")}${ours ? c.cy(`  (${ours} of ours)`) : ""}`);
        log({ kind: "verified", index: b.batchIndex, posts: v.entries.length, ours });
        // Instant-exit attestations: if ExitVault is deployed, sign matching CREATE2 withdrawals into the inbox.
        try {
          const acc = await settler().catch(() => null);
          if (acc?.exitVault && v.withdrawals?.length) {
            const art = ARTIFACT_EXIT();
            const deadline = Math.floor(Date.now() / 1000) + Number(f["exit-deadline"] ?? 3600);
            const target = { evmChainId: 9800, vault: acc.exitVault, chainId: CHAIN, rollupId: id };
            const pqc = await pqcKeypairFromEnv(rdk, tx.address, { QORE_MNEMONIC: loadAccount("watcher").mnemonic });
            const memberHex = qorToEvm(tx.address).slice(2).toLowerCase();
            const claims = [];
            for (const u of USERS.filter(hasAccount)) {
              const payout = qorToEvm(addr(u));
              const exitAddr = await publicClient.readContract({
                address: acc.exitVault, abi: art.abi, functionName: "exitAddressOf", args: [payout],
              });
              const exitQor = evmToQor(exitAddr);
              for (const w of v.withdrawals) {
                if (w.recipient !== exitQor) continue;
                claims.push({
                  batchIndex: b.batchIndex,
                  stateRoot: String(b.stateRoot).replace(/^0x/, "").toLowerCase(),
                  withdrawalIndex: Number(w.index),
                  amountUqor: BigInt(w.amount),
                  exitAddress: String(exitAddr).slice(2).toLowerCase(),
                  deadline,
                });
              }
            }
            if (claims.length) {
              const signed = claims.map((claim) => signExitClaim(target, pqc.keypair.secretKey, claim));
              const posts = attestationPosts({ vault: acc.exitVault, member: memberHex, claims: signed });
              const w = await wallet("watcher");
              for (const data of posts) {
                const res = await w.signAndBroadcast([postRollupDataMsg({ poster: tx.address, rollupId: id, data })], "auto");
                console.log(c.d(`    exit attest ${posts.length} post(s) for ${claims.length} claim(s)  ${EXPLORER}${res.transactionHash}`));
                log({ kind: "tx", what: `exit attestation batch ${b.batchIndex} (${claims.length} claims)`, hash: res.transactionHash });
              }
            }
          }
        } catch (e) {
          if (!quiet) console.log(c.d(`    exit attest skipped: ${String(e.message ?? e).slice(0, 100)}`));
        }
      } else {
        const ckey = `${id}:${b.batchIndex}@${b.submittedAt}`;
        const field = v.stateOk === false ? "stateRoot" : "withdrawalsRoot";
        clock.detected(ckey, { lie: field });
        console.log(`  ${tag}: published root ${c.r(short(b.stateRoot))}, honest root ${c.g(short(v.honestRoot))}  ${c.r("FRAUD")}`);
        console.log(c.d(`    fraud proof ${v.proof.length} B, local check: ${v.proofChecks ? "holds" : "FAILS"}`));
        const alert = makeMismatchAlert({
          chainId: CHAIN, rollupId: id, batchIndex: b.batchIndex, field,
          claimed: b.stateRoot, honest: v.honestRoot, firstBadSeq: v.entries?.[0]?.seq,
        });
        console.log(`    ${c.r("mismatch")}  ${formatMismatchAlert(alert)}`);
        const stamp = withValidityAxis({ settlement: b.status, validity: "mismatch" });
        if (stamp.scary) console.log(c.r("    scary: batch looks final-shaped but re-execution mismatches"));
        log({ kind: "fraud-detected", index: b.batchIndex, root: b.stateRoot, honest: v.honestRoot, mismatch: alert, validity: stamp, field });
        if (isFinal(b.status)) console.log(c.r("    window already closed: too late to challenge"));
        else if (!v.proofChecks) console.log(c.y("    not challenging: our proof does not check locally (it would forfeit the challenge)"));
        else {
          openFraud.set(ckey, {
            index: b.batchIndex,
            status: b.status,
            proofHex: bytesToHex(v.proof),
            field,
            claimed: b.stateRoot,
            honest: v.honestRoot,
          });
        }
        return;
      }
      // confidentiality coverage of OUR payments, without decrypting anything
      const { pairs, unbound, bareTxs } = pairInstructions(v.entries, { executed: v.executed, links: v.links });
      const mine = (p) => ROLES.some((r) => hasAccount(r) && p.poster === addr(r));
      const P = pairs.filter(mine), U = unbound.filter(mine), B = bareTxs.filter(mine);
      if (!P.length && !U.length && !B.length) return;
      const cur = hasAccount("auditor") ? await rest.getKemKey(addr("auditor")).catch(() => undefined) : undefined;
      const curFp = cur ? bytesToHex(kemKeyFingerprint(cur.publicKey)) : auditorFp;
      const retired = new Set((state.rotations ?? []).filter((r) => r.role === "auditor").map((r) => r.oldFp));
      const stale = P.filter((p) => !p.post.fingerprints.includes(curFp) && p.post.fingerprints.some((f) => retired.has(f)) && cur && Number(v.entries[p.i].height) >= cur.registeredHeight);
      const toAuditor = curFp ? P.filter((p) => p.post.fingerprints.includes(curFp)).length : P.length;
      const line = `${P.length}/${P.length + B.length} of our payments sealed and bound, ${toAuditor} open to the auditor's current key${stale.length ? `, ${stale.length} STALE (sealed to a retired key after rotation)` : ""}`;
      const warn = U.length || B.length || toAuditor < P.length;
      console.log(`    ${warn ? c.y(line) : c.g(line)}${U.length ? c.y(`; unbound: ${U.map((u) => u.reason).join("; ")}`) : ""}`);
      log({ kind: "coverage", index: b.batchIndex, sealed: P.length, bare: B.length, unbound: U.length, toAuditor, stale: stale.length });
      // Portable coverage receipt signed by the watcher (ML-DSA-87).
      try {
        const body = makeCoverageBody({
          chainId: CHAIN, rollupId: id, batchIndex: b.batchIndex, batchStatus: b.status,
          rootsMatch: v.valid === true, sealed: P.length, bare: B.length, unbound: U.length,
          toAuditor, stale: stale.length, watcher: tx.address,
        });
        const pqc = await pqcKeypairFromEnv(rdk, tx.address, { QORE_MNEMONIC: loadAccount("watcher").mnemonic });
        const sig = pqcSign(pqc.keypair.secretKey, coverageMessage(body));
        const ok = pqcVerify(pqc.keypair.publicKey, coverageMessage(body), sig);
        mkdirSync(EVIDENCE, { recursive: true });
        const out = path.join(EVIDENCE, `coverage-${id}-batch${b.batchIndex}.json`);
        writeFileSync(out, JSON.stringify({ ...body, mldsa87: bytesToHex(sig), watcherPublicKey: bytesToHex(pqc.keypair.publicKey), sigOk: ok }, null, 2));
        if (!quiet) console.log(c.d(`    coverage receipt → ${path.relative(ROOT, out)} (${ok ? "sig ok" : "sig FAIL"})`));
      } catch (e) {
        if (!quiet) console.log(c.d(`    coverage receipt skipped: ${e.message.slice(0, 80)}`));
      }
    };
    for (;;) {
      try {
        await rp.sync({ onBatch });
        const open = [...openFraud.entries()].map(([key, row]) => ({ key, ...row }));
        if (open.length) {
          const rows = await tracker.tick(open);
          for (const row of rows) {
            if (row.ours?.state === "included" || row.ours?.state === "stopped" || row.status === "rejected") {
              openFraud.delete(row.key);
            } else if (row.ours?.state === "retrying" && row.ours?.attempts > 1) {
              console.log(c.d(`    challenge retry #${row.ours.attempts} for batch ${row.index}`));
            }
          }
        }
        if (takeover && !shared() && hasAccount("operator")) {
          try {
            const tip = await rp.preview();
            if (tip.entries?.length) {
              console.log(c.cy(`  takeover: ${tip.entries.length} unbatched post(s) → submitBatch`));
              await cmds.batch();
            }
          } catch (e) {
            console.log(c.d(`  takeover batch skipped: ${String(e.message ?? e).slice(0, 140)}`));
          }
        }
      } catch (e) {
        console.log(c.d(`  (poll error: ${e.message.slice(0, 160)})`));
      }
      if (f.once) return;
      await sleep(Number(f.interval ?? 4) * 1000);
    }
  },

  // ---------- one-shot story for the demo video ----------
  async demo() {
    const id = rollupId();
    console.log(c.b(`\n▸ 1. Ana pays Ben for an invoice; the details are sealed to Ana, Ben and the auditor`));
    await cmds.pay("ana", "ben", "0.75", "--ref", "INV-2026-0042", "--memo", "12 wheels Gruyere AOP, net 30, IBAN CH93 0076 2011 6238 5295 7");
    console.log(c.b(`\n▸ 2. Ben leaves the rollup with part of it`));
    await cmds.exit("ben", "0.25", "--ref", "W-0007", "--memo", "payroll top-up");
    console.log(c.b(`\n▸ 3. What the public sees`));
    await cmds.peek();
    console.log(c.b(`\n▸ 4. What the auditor sees`));
    await cmds.audit();
    console.log(c.b(`\n▸ 5. The operator settles a batch on QoreChain`));
    await cmds.batch();
    await cmds.status();
    console.log(c.d(`\nNext: after the challenge window → bergwacht withdraw, bergwacht receipt; to see the watchtower slash a liar → bergwacht cheat while bergwacht watch runs.`));
    void id;
  },
};

const HELP = `
${c.b("Bergwacht")}: a post-quantum payment rollup on QoreChain (testnet).

  setup
    init                         create operator, watcher, auditor, ana, ben (keys in ${DIR})
    balances                     QOR on each account
    fund [QOR]                   operator sends fee money to the others (default 3 QOR)
    keys                         auditor, ana, ben publish ML-KEM-1024 keys on chain
  rollup
    rollups                      every rollup on the testnet
    create [id]                  create the rollup (optimistic, qledger-v1, based) and bond
    deposit <user> <QOR>         credit a user's L2 account
    pay <from> <to> <QOR> --ref R --memo M [--signed]
                                 L2 transfer + sealed instruction, one hybrid-signed tx
                                 (--signed: v2 payer ML-DSA-44 over memo; one KEM recipient)
    fastexit <user> <QOR> [--signed]
                                 withdraw to the LP with a sealed "pay me here"; lp pays at once
    quote-fastexit <user> <QOR>  would the LP pay? fee, exposure cap, pinned ML-KEM
    pin-lp                       pin the LP's on-chain ML-KEM fingerprint (+ default exposure cap)
    lp                           LP: pay valid fast exits now, ML-DSA-87 receipt, collect later
    exit <user> <QOR> --ref R [--signed]
                                 L2 withdrawal to the user's qor1 address + sealed instruction
    batch                        re-execute the inbox, submit the next batch (ML-DSA-87 anchor)
    status                       rollup, bond, inbox, batches, L2 balances
    withdraw [batch] [i]         pay withdrawal i of a final batch with a Merkle proof
    receipt [batch]              build + verify a settlement receipt (saved to evidence/)
    verify <receipt.json>        verify a receipt against the chain
  confidentiality
    peek                         the inbox as the public sees it
    audit                        the auditor opens and reconciles every sealed instruction
    finality                     sealed payments: determined → settled / disputed
    data-receipt <seq>           prove a sealed post sits in a final batch (evidence/data-receipt-*.json)
  watchtower
    watch [--once] [--takeover]  re-execute every batch, prove fraud, coverage;
                                 --takeover: host also submitBatch when inbox has posts (not for guests)
    board [--max-posts N]        re-execute every based rollup on the testnet (evidence/network-board.json)
    cheat [--lie stateRoot|withdrawalsRoot]
                                 the operator publishes a batch with a wrong root
    disclose <seq> [--as role]   ticket opening ONE payment for a regulator (+ tampered negative)
    check-ticket <file>          anyone checks a ticket against QoreChain
    rotate [auditor]             crypto-agility drill: rotate the ML-KEM-1024 key on chain
  evm (BergwachtSettlement + ExitVault)
    evm-setup [QOR]              fund the unified EVM account, register its ML-DSA-87 key
    deploy                       deploy BergwachtSettlement through a hybrid-opened EVM window
    deploy-exit [--fee-bps 50] [--quorum 0x…] [--fund QOR]
    exit-address <user|0x>       CREATE2 address for L2 withdraw → vault
    front --batch N --index I --payout <user|0x> [--broadcast]
                                 vault.front from inbox attestations (AlreadyFronted on retry)
                                 deploy BergwachtExitVault (CREATE2 + ML-DSA-87 quorum)
    exit-address <user|0x>       CREATE2 repayment address for a payout
    settle [batch]               attest a batch anchor on the EVM (pqcVerify + pqcKeyStatus)
    prove <user> [atLeast]       prove an L2 balance against the attested root (SHA-256 witness)
    exit-packet <user> <QOR> --release-height N
                                 seal withdrawal for watcher to post later
    release-exit-packet <file>   watcher posts packet when tip ≥ release_height
  q-day
    qday [--twin]                Mallory holds Ana's classical key: every attempt is refused
                                 (--twin: classical EVM settlement accepts invented root offline)
  shared rollup
    use <rollup-id>              run on an existing based qledger rollup (fees only)
    link                         link each user's wallet to its L2 account (ML-DSA-44)
  evidence                       write evidence/ONCHAIN.md from the event log
  demo                           pay → exit → peek → audit → batch → status
`;

const [cmd, ...args] = process.argv.slice(2);
if (!cmd || !cmds[cmd]) { console.log(HELP); process.exit(cmd && cmd !== "help" ? 1 : 0); }
try {
  await cmds[cmd](...args);
  process.exit(process.exitCode ?? 0);
} catch (e) {
  console.error(c.r(`error: ${e.message}`));
  process.exit(1);
}
