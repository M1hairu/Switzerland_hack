#!/usr/bin/env node
// Bergwacht: a post-quantum payment rollup on QoreChain.
// Public settlement, sealed payment instructions (ML-KEM-1024), an always-on watchtower.
//
//   bergwacht help
//
// Testnet only. Built on @qorechain/rdk; the rollup lifecycle follows QoreChain's Workshop 4
// example (github.com/qorechain/build-before-qday, Apache-2.0).

import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  signQledgerTx, encodeQledgerTx, decodeQledgerTx, planQledgerBatch, postRollupDataMsg,
  qledgerWithdrawalProof, buildSettlementReceipt, verifySettlementReceipt, decodeRdkTxError,
  kemKeyFingerprint, QledgerLedger,
} from "@qorechain/rdk";
import {
  DIR, CHAIN, EXPLORER, rdk, rest, c, short, qor, sleep, ROLES, USERS, createAccount, loadAccount, hasAccount,
  kemKeys, l2Keys, l2Owner, connect, check, waitBlocks, state, save, rollupId, ledgerFrom, ledgerToJson,
  honestTip, log, bytesToHex, stripAnsi,
} from "../src/lib.mjs";
import { sealInstruction, parseInstructionPost, openInstruction, pairInstructions, recipientsFromChain, l2TxHash } from "../src/sealed.mjs";
import { batchEntries, entriesBetween } from "../src/inbox.mjs";
import { wallet } from "../src/wallet.mjs";
import { Replayer } from "../src/watchtower.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EVIDENCE = path.join(ROOT, "evidence");
const MAX_MEMO = 280;
const addr = (role) => loadAccount(role).address;
const toUqor = (q) => {
  const v = Math.round(Number(q) * 1e6);
  if (!Number.isFinite(v) || v <= 0) throw new Error(`bad amount: ${q}`);
  return v;
};
const isFinal = (s) => String(s).toUpperCase().includes("FINAL");
const isRejected = (s) => String(s).toUpperCase().includes("REJECT");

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

function nextNonce(user) {
  state.nonces ??= {};
  const n = state.nonces[user] ?? 0;
  return n;
}
function bumpNonce(user) {
  state.nonces ??= {};
  state.nonces[user] = (state.nonces[user] ?? 0) + 1;
  save();
}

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
    console.log(c.d("fund the operator with ~12,100 test QOR (rollup stake 10,000 + submitter bond 1,000 + fees), then: bergwacht fund"));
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
    }
  },

  // Each party publishes its ML-KEM-1024 key in QoreChain's KEM registry (the public phone book).
  async keys() {
    for (const role of ["auditor", ...USERS]) {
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

  // ---------- payments ----------
  async pay(...args) {
    const f = flags(args);
    const [from, to, amount] = f._;
    if (!USERS.includes(from) || !USERS.includes(to) || !amount) throw new Error('usage: bergwacht pay <from> <to> <QOR> --ref INV-1 --memo "…"');
    const memo = String(f.memo ?? "");
    if (Buffer.byteLength(memo) > MAX_MEMO) throw new Error(`memo is limited to ${MAX_MEMO} bytes (the inbox takes 6 KiB per post)`);
    const id = rollupId();
    const nonce = nextNonce(from);
    const l2 = signQledgerTx({ chainId: CHAIN, rollupId: id, ...l2Keys(from), nonce, to: l2Keys(to).accountId, amount: toUqor(amount) });
    const txBytes = encodeQledgerTx(l2);
    const recipients = await recipientsFromChain(rest, [addr(from), addr(to), addr("auditor")]);
    const post = sealInstruction({ chainId: CHAIN, rollupId: id, txBytes, recipients, body: { ref: String(f.ref ?? ""), memo, payer: from, payee: to } });
    await postPair(from, id, post, txBytes, `${from} pays ${to} ${amount} QOR  ${c.cy(`[sealed: ${f.ref ?? "no ref"}]`)}`);
    bumpNonce(from);
  },

  // A user asks to leave the rollup: an L2 withdrawal to its own qor1 address, with a sealed reason.
  async exit(...args) {
    const f = flags(args);
    const [user, amount] = f._;
    if (!USERS.includes(user) || !amount) throw new Error('usage: bergwacht exit <user> <QOR> --ref W-1 --memo "…"');
    const id = rollupId();
    const nonce = nextNonce(user);
    const l2 = signQledgerTx({ chainId: CHAIN, rollupId: id, ...l2Keys(user), nonce, recipient: addr(user), amount: toUqor(amount) });
    const txBytes = encodeQledgerTx(l2);
    const recipients = await recipientsFromChain(rest, [addr(user), addr("auditor")]);
    const post = sealInstruction({ chainId: CHAIN, rollupId: id, txBytes, recipients, body: { ref: String(f.ref ?? ""), memo: String(f.memo ?? ""), payer: user, payee: addr(user) } });
    await postPair(user, id, post, txBytes, `${user} withdraws ${amount} QOR to QoreChain  ${c.cy(`[sealed: ${f.ref ?? "no ref"}]`)}`);
    bumpNonce(user);
  },

  // ---------- sequencing and settlement ----------
  // Operator re-executes the inbox from the last honest batch and submits the next batch;
  // the RDK signs its anchor with ML-DSA-87.
  async batch() {
    const id = rollupId();
    const tx = await connect("operator");
    const tip = honestTip();
    const parent = tip ? ledgerFrom(tip.accounts) : new QledgerLedger();
    await waitBlocks(2);
    const plan = await planQledgerBatch(rest, { chainId: CHAIN, rollupId: id, submitter: tx.address, ledger: parent });
    if (!plan.entries.length) { console.log("inbox is empty: nothing to batch"); return; }
    const sealed = plan.entries.filter((e) => parseInstructionPost(e.payload)).length;
    const l2 = plan.entries.filter((e) => decodeQledgerTx(e.payload)).length;
    check(await tx.submitBatch(plan.input, { fee: "auto" }),
      `batch ${plan.input.batchIndex}: ${plan.entries.length} posts (${l2} L2 txs, ${sealed} sealed instructions), anchor signed with ML-DSA-87`);
    state.batches ??= {};
    state.batches[String(plan.input.batchIndex)] = {
      honest: true,
      accounts: ledgerToJson(plan.ledger),
      withdrawals: plan.result.withdrawals.map((w) => ({ index: String(w.index), recipient: w.recipient, amount: String(w.amount) })),
      stateRoot: bytesToHex(plan.input.stateRoot),
      at: new Date().toISOString(),
    };
    save();
    log({ kind: "batch", index: Number(plan.input.batchIndex), honest: true, posts: plan.entries.length, sealed, l2 });
  },

  // A dishonest operator: the same honest plan, one bit of the state root flipped.
  async cheat() {
    const id = rollupId();
    const tx = await connect("operator");
    const tip = honestTip();
    const parent = tip ? ledgerFrom(tip.accounts) : new QledgerLedger();
    await waitBlocks(2);
    const plan = await planQledgerBatch(rest, { chainId: CHAIN, rollupId: id, submitter: tx.address, ledger: parent });
    if (!plan.entries.length) throw new Error("inbox is empty: post a payment first (bergwacht pay …)");
    const wrong = plan.input.stateRoot.slice();
    wrong[31] ^= 1;
    check(await tx.submitBatch({ ...plan.input, stateRoot: wrong }, { fee: "auto", anchor: "off" }), c.y(`batch ${plan.input.batchIndex}: published with a WRONG state root`));
    state.batches ??= {};
    state.batches[String(plan.input.batchIndex)] = { honest: false, stateRoot: bytesToHex(wrong), at: new Date().toISOString() };
    save();
    log({ kind: "batch", index: Number(plan.input.batchIndex), honest: false });
    console.log(c.d("  the operator's bond is now at stake: anyone may prove the root wrong during the challenge window"));
  },

  async status() {
    const id = rollupId();
    const r = await rest.getRollup(id);
    console.log(c.b(`rollup ${id}`) + `  ${r.status.replace("ROLLUP_STATUS_", "").toLowerCase()}, ${r.settlementMode.replace("SETTLEMENT_MODE_", "").toLowerCase()}, challenge window ${r.challengeWindowSec ?? 3600} s`);
    console.log(`  operator ${r.creator}   stake ${qor(r.stakeAmount)}   withdrawals pool ${qor(r.escrowBalance)}`);
    const bond = await rest.getSubmitterBond(id, r.creator);
    console.log(`  submitter bond ${qor(bond.amount)}   batches waiting for finality: ${bond.pending}`);
    const inbox = await rest.getInbox(id);
    console.log(`  inbox: ${inbox.headSequence} posts, ${inbox.consumedSequence} settled in batches`);
    const batches = await rest.listBatches(id);
    for (const b of batches) {
      const S = b.status.toUpperCase();
      const col = S.includes("FINAL") ? c.g : S.includes("REJECT") || S.includes("CHALLENG") ? c.r : c.y;
      console.log(`  batch ${b.batchIndex}  ${col(b.status.padEnd(28))} ${String(b.txCount).padStart(2)} posts  root ${b.stateRoot.slice(0, 16)}…  block ${b.submittedAt}${b.finalizedAt ? `, final at ${b.finalizedAt}` : ""}`);
    }
    if (!batches.length) console.log("  no batches yet");
    const tip = honestTip();
    if (tip) {
      console.log(c.b("  L2 balances") + c.d(` (after batch ${tip.index})`));
      for (const a of tip.accounts) {
        const who = l2Owner(a.id);
        if (who) console.log(`    ${who.padEnd(6)} ${qor(a.balance).padStart(14)}  nonce ${a.nonce}`);
      }
    }
  },

  // Pay a withdrawal of a final batch on QoreChain with a Merkle proof; a second try is refused.
  async withdraw(batchArg, whichArg = "0") {
    const id = rollupId();
    const bi = Number(batchArg ?? honestTip()?.index ?? 0);
    const rec = state.batches?.[String(bi)];
    if (!rec?.withdrawals?.length) throw new Error(`batch ${bi} has no withdrawals we know of`);
    const b = await rest.getBatch(id, bi);
    if (!isFinal(b.status)) throw new Error(`batch ${bi} is ${b.status}: withdrawals are paid after the challenge window`);
    const tx = await connect("operator");
    const ws = rec.withdrawals.map((w) => ({ index: BigInt(w.index), recipient: w.recipient, amount: BigInt(w.amount) }));
    const i = Number(whichArg);
    if (!ws[i]) throw new Error(`batch ${bi} has ${ws.length} withdrawals (0 to ${ws.length - 1})`);
    const before = BigInt(await rest.getBalance(ws[i].recipient));
    const proof = qledgerWithdrawalProof(CHAIN, id, ws, i);
    console.log(c.d(`  Merkle proof of withdrawal #${ws[i].index}: ${proof.length} hashes, checked by the chain against batch ${bi}'s withdrawals root`));
    const input = { rollupId: id, batchIndex: bi, withdrawalIndex: ws[i].index, recipient: ws[i].recipient, denom: "uqor", amount: ws[i].amount, proof };
    check(await tx.executeWithdrawal(input, { fee: "auto" }), `withdrawal #${ws[i].index}: ${qor(ws[i].amount)} → ${ws[i].recipient.slice(0, 14)}…`);
    const after = BigInt(await rest.getBalance(ws[i].recipient));
    console.log(`  recipient on QoreChain: ${qor(before)} → ${c.g(qor(after))}`);
    try {
      const again = await tx.executeWithdrawal(input, { fee: "auto" });
      console.log(again.code === 0 ? c.r("  paid twice (should never happen)") : `  the same withdrawal again: ${c.g("REFUSED")} (${decodeRdkTxError({ code: again.code, codespace: again.codespace ?? "", rawLog: again.rawLog }).message})`);
    } catch (e) {
      console.log(`  the same withdrawal again: ${c.g("REFUSED")} by the chain (${e.message.split("\n")[0].slice(0, 120)})`);
    }
  },

  // A portable settlement receipt anyone can check against QoreChain; saved to evidence/.
  async receipt(batchArg) {
    const id = rollupId();
    const bi = Number(batchArg ?? honestTip()?.index ?? 0);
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
  async verify(file) {
    if (!file) throw new Error("usage: bergwacht verify <receipt.json>");
    const { readFileSync } = await import("node:fs");
    const r = JSON.parse(readFileSync(file, "utf8"));
    const v = await verifySettlementReceipt(r, { client: rdk });
    console.log(`${path.basename(file)}: ${v.valid ? c.g("VALID") : c.r("NOT VALID")}`);
    for (const [k, ok] of Object.entries(v.checks)) console.log(`  ${ok ? c.g("✓") : c.r("✗")} ${k}`);
    if (!v.valid) process.exitCode = 2;
  },

  // ---------- confidentiality ----------
  // The auditor opens every sealed instruction in the inbox and reconciles it with its L2 tx.
  async audit(fromArg = "0", toArg) {
    const id = rollupId();
    const inbox = await rest.getInbox(id);
    const to = Number(toArg ?? inbox.headSequence);
    const entries = await entriesBetween(id, Number(fromArg), to);
    const { pairs, unbound, bareTxs } = pairInstructions(entries);
    const me = addr("auditor");
    const dk = kemKeys("auditor").secretKey;
    console.log(c.b(`auditor ${me}: inbox posts ${Number(fromArg) + 1}..${to} of ${id}`));
    const rows = [];
    for (const p of pairs) {
      let line;
      try {
        const r = openInstruction({ chainId: CHAIN, rollupId: id, post: p.post, member: me, decapsulationKey: dk, txBytes: p.txBytes });
        const ok = r.valid ? c.g("reconciled") : c.r(`MISMATCH ${JSON.stringify(r.checks)}`);
        const payee = USERS.includes(r.body.payee) ? r.body.payee : short(r.body.payee);
        line = `  #${String(entries[p.i].seq).padStart(3)}  ${String(r.body.payer).padEnd(4)} → ${String(payee).padEnd(18)} ${qor(r.body.amount).padStart(12)}  ${c.cy(String(r.body.ref).padEnd(14))} ${r.body.memo ? `"${r.body.memo}"` : ""}  ${ok}`;
        rows.push({ seq: entries[p.i].seq, ...r.body, valid: r.valid });
      } catch (e) {
        line = `  #${String(entries[p.i].seq).padStart(3)}  ${c.r("cannot open")}: ${e.message.slice(0, 80)}`;
      }
      console.log(line);
    }
    for (const u of unbound) console.log(`  #${String(entries[u.i].seq).padStart(3)}  ${c.y("sealed post not bound")}: ${u.reason}`);
    for (const b of bareTxs) console.log(`  #${String(entries[b.i].seq).padStart(3)}  ${c.y("L2 tx with no sealed instruction")} from ${short(b.poster)}`);
    console.log(c.d(`  ${pairs.length} sealed payments, ${unbound.length} unbound posts, ${bareTxs.length} bare L2 txs`));
    log({ kind: "audit", pairs: pairs.length, unbound: unbound.length, bare: bareTxs.length, reconciled: rows.filter((r) => r.valid).length });
    return rows;
  },

  // What the public sees: the same inbox, read without any key.
  async peek(fromArg = "0", toArg) {
    const id = rollupId();
    const inbox = await rest.getInbox(id);
    const entries = await entriesBetween(id, Number(fromArg), Number(toArg ?? inbox.headSequence));
    console.log(c.b(`public view of ${id}: what anyone reading QoreChain sees`));
    for (const e of entries) {
      const s = parseInstructionPost(e.payload);
      const t = decodeQledgerTx(e.payload);
      if (s) console.log(`  #${String(e.seq).padStart(3)}  ${c.cy("sealed instruction")}  ${e.payload.length} B, ML-KEM-1024 to ${s.members.length} keys, for L2 tx ${short(bytesToHex(s.txHash))}  ${c.d(bytesToHex(e.payload.slice(-24)))}`);
      else if (t) console.log(`  #${String(e.seq).padStart(3)}  L2 tx ${short(bytesToHex(l2TxHash(e.payload)))}  ${qor(t.amount)} ${t.to ? `→ L2 ${short(bytesToHex(t.to))}` : `→ withdraw ${short(t.recipient)}`}  nonce ${t.nonce}`);
      else if (e.poster.startsWith("deposit:")) console.log(`  #${String(e.seq).padStart(3)}  deposit from ${short(e.poster.slice(8))}`);
      else console.log(`  #${String(e.seq).padStart(3)}  other post (${e.payload.length} B) — ignored by execution`);
    }
  },

  // ---------- watchtower ----------
  // Runs all day as the watcher account: for every new batch it (1) re-executes the inbox with the
  // chain's own rule and challenges a wrong root with a fraud proof, and (2) checks that every L2
  // payment carries a sealed instruction bound to it and addressed to the auditor's on-chain key.
  async watch(...args) {
    const f = flags(args);
    const id = rollupId();
    const tx = await connect("watcher");
    const replay = new Replayer(id);
    const auditorKey = hasAccount("auditor") ? await rest.getKemKey(addr("auditor")).catch(() => undefined) : undefined;
    const auditorFp = auditorKey ? bytesToHex(kemKeyFingerprint(auditorKey.publicKey)) : undefined;
    const status = new Map();
    console.log(c.b(`watchtower ${tx.address} on ${id}`) + c.d(`  (independent re-execution every ${f.interval ?? 4}s; Ctrl-C to stop)`));
    log({ kind: "watch-start", watcher: tx.address });
    for (;;) {
      try {
        const batches = (await rest.listBatches(id)).sort((a, b) => a.batchIndex - b.batchIndex || a.submittedAt - b.submittedAt);
        for (const b of batches) {
          const key = replay.key(b);
          if (replay.done.has(key)) {
            if (status.get(key) !== b.status) {
              status.set(key, b.status);
              console.log(`  batch ${b.batchIndex} is now ${isFinal(b.status) ? c.g(b.status) : isRejected(b.status) ? c.r(b.status) : b.status}`);
              log({ kind: "batch-status", index: b.batchIndex, status: b.status });
            }
            continue;
          }
          replay.done.add(key);
          status.set(key, b.status);
          // (1) correctness: re-execute the inbox range on our own copy of the state
          const r = await replay.check(b);
          if (r.skipped) { console.log(c.d(`  batch ${b.batchIndex}: ${r.skipped}`)); continue; }
          if (r.valid) {
            console.log(`  batch ${b.batchIndex}: ${r.entries.length} posts re-executed, root ${short(b.stateRoot)} ${c.g("matches")}`);
            log({ kind: "verified", index: b.batchIndex, posts: r.entries.length });
          } else {
            console.log(`  batch ${b.batchIndex}: published root ${c.r(short(b.stateRoot))}, honest root ${c.g(short(r.honestRoot))}  ${c.r("FRAUD")}`);
            console.log(c.d(`    fraud proof ${r.proof.length} B, local check: ${r.proofChecks}`));
            log({ kind: "fraud-detected", index: b.batchIndex, root: b.stateRoot, honest: r.honestRoot });
            if (isFinal(b.status)) {
              console.log(c.r("    window already closed: too late to challenge"));
            } else {
              const before = BigInt(await rest.getBalance(tx.address));
              try {
                check(await tx.challengeBatch({ rollupId: id, batchIndex: BigInt(b.batchIndex), proof: r.proof }, { fee: "auto" }), `challenge batch ${b.batchIndex}: the chain re-executes it`);
                const after = BigInt(await rest.getBalance(tx.address));
                const nb = await rest.getBatch(id, b.batchIndex).catch(() => null);
                console.log(`    batch is now ${c.r(nb?.status ?? "rejected")}; operator bond slashed (half burned, half to us); watchtower ${qor(before)} → ${c.g(qor(after))}`);
                log({ kind: "challenge", index: b.batchIndex, reward: String(after - before) });
              } catch (e) {
                const nb = await rest.getBatch(id, b.batchIndex).catch(() => null);
                if (nb && isRejected(nb.status)) {
                  console.log(c.g("    already rejected: another watchtower proved it first"));
                  log({ kind: "challenge", index: b.batchIndex, reward: "0", by: "another watchtower" });
                } else console.log(c.r(`    challenge failed: ${e.message.slice(0, 200)}`));
              }
              const rec = state.batches?.[String(b.batchIndex)];
              if (rec && !rec.honest) { rec.rejected = true; save(); }
            }
          }
          // (2) confidentiality coverage, without decrypting anything
          const { pairs, unbound, bareTxs } = pairInstructions(r.entries);
          const toAuditor = auditorFp ? pairs.filter((p) => p.post.fingerprints.includes(auditorFp)).length : pairs.length;
          const total = pairs.length + bareTxs.length;
          const line = total === 0 ? "no payments in this batch" : `${pairs.length}/${total} payments sealed, ${toAuditor} open to the auditor`;
          const warn = unbound.length || bareTxs.length || toAuditor < pairs.length;
          console.log(`    ${warn ? c.y(line) : c.g(line)}${unbound.length ? c.y(`, ${unbound.length} unbound sealed posts`) : ""}`);
          log({ kind: "coverage", index: b.batchIndex, sealed: pairs.length, bare: bareTxs.length, unbound: unbound.length, toAuditor });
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
    pay <from> <to> <QOR> --ref R --memo M
                                 L2 transfer + sealed instruction, one hybrid-signed tx
    exit <user> <QOR> --ref R    L2 withdrawal to the user's qor1 address + sealed instruction
    batch                        re-execute the inbox, submit the next batch (ML-DSA-87 anchor)
    status                       rollup, bond, inbox, batches, L2 balances
    withdraw [batch] [i]         pay withdrawal i of a final batch with a Merkle proof
    receipt [batch]              build + verify a settlement receipt (saved to evidence/)
    verify <receipt.json>        verify a receipt against the chain
  confidentiality
    peek                         the inbox as the public sees it
    audit                        the auditor opens and reconciles every sealed instruction
  watchtower
    watch [--once]               re-execute every batch, prove fraud, check sealed coverage
    cheat                        the operator publishes a batch with a wrong state root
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
