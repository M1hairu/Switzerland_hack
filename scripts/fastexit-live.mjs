#!/usr/bin/env node
// Live automated fast exit on Diana (#261): BergwachtExitVault deployed, a quorum of two ML-DSA-87
// attestations posted to the rollup inbox, a relayer that fronts the exit BEFORE the batch is
// final, the normal L1 withdrawal after finality, one sweep that repays the vault.
//
//   node scripts/fastexit-live.mjs deploy | fund [QOR] | request [QOR] | attest | front | pay | sweep | status
//
// Quorum = auditor + EVM settler (both hold a registered ML-DSA-87 key; the watcher key is not used).
// The relayer and the sweeper are the settler account; withdrawal execution is the operator account
// ("anyone proves a withdrawal leaf"). State: $BERGWACHT_DIR/fastexit-live.json (no keys in it).
// Testnet only (qorechain-diana). Every step is idempotent: it reads the vault first.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { getAddress, parseEventLogs } from "viem";
import {
  signQledgerTx, encodeQledgerTx, postRollupDataMsg, qledgerWithdrawalProof, bech32ToHex, hexToBech32, bytesToHex,
  pqcKeypairFromEnv,
} from "@qorechain/rdk";
import { DIR, CHAIN, explorerTx, rdk, rest, loadAccount, l2Keys, connect, check, waitBlocks, log, short, qor } from "../src/lib.mjs";
import { settler, saveSettler, openWindow, walletFor, publicClient, ARTIFACT_EXIT } from "../src/evm.mjs";
import { wallet } from "../src/wallet.mjs";
import { Replayer, isFinal } from "../src/watchtower.mjs";
import { sealInstruction } from "../src/sealed.mjs";
import { recipientsFromChain } from "../src/sealed.mjs";
import { entriesBetween } from "../src/inbox.mjs";
import { signExitClaim, attestationPosts, EVM_CHAIN_ID_DIANA } from "../src/instant-exit.mjs";
import { relayOnChain, sweepOnChain, nextStep } from "../src/exit-live.mjs";
import { parseQor } from "../src/amount.mjs";

const ROLLUP = process.env.BERGWACHT_ROLLUP ?? "bergwacht-1";
const FILE = path.join(DIR, "fastexit-live.json");
const load = () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {});
const save = (patch) => writeFileSync(FILE, JSON.stringify({ ...load(), ...patch }, null, 2), { mode: 0o600 });
const stamp = (key) => save({ times: { ...(load().times ?? {}), [key]: new Date().toISOString() } });
const hex0x = (qor1) => getAddress(`0x${bech32ToHex(qor1).replace(/^0x/, "")}`);
const FEE_BPS = 50;

async function quorumKeys() {
  const aud = loadAccount("auditor");
  const env = { QORE_MNEMONIC: aud.mnemonic };
  const signer = await (await import("@qorechain/rdk")).signerFromEnv(env);
  const [a] = await signer.getAccounts();
  const k = await pqcKeypairFromEnv(rdk, a.address, env);
  const st = await settler();
  return [
    { name: "auditor", member: hex0x(aud.address), secretKey: k.keypair.secretKey, publicKey: k.keypair.publicKey },
    { name: "settler", member: getAddress(st.evm), secretKey: st.pqc.secretKey, publicKey: st.pqc.publicKey },
  ];
}

async function vaultCtx() {
  const st = await settler();
  const address = st.exitVault;
  if (!address) throw new Error("deploy first: node scripts/fastexit-live.mjs deploy");
  const art = ARTIFACT_EXIT();
  return { st, address, abi: art.abi, art };
}

/** One scoped EVM window (only the vault as target), then the call. */
async function evmCall(fn, args, { gas = 4_000_000n, maxTxs = 2 } = {}) {
  const { st, address, abi } = await vaultCtx();
  await publicClient.simulateContract({ address, abi, functionName: fn, args, account: st.evm });
  const h = await openWindow(st, { blocks: 300, maxTxs, maxValueUqor: 3_000_000, allowedTargets: [address] });
  console.log(`  ok  scoped EVM window (only ${short(address)})  ${explorerTx(h)}`);
  log({ kind: "tx", what: `open scoped EVM window (only ${address}, ${maxTxs} txs)`, hash: h });
  await waitBlocks(3);
  const hash = await walletFor(st).writeContract({ address, abi, functionName: fn, args, gas });
  const rc = await publicClient.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`${fn} reverted: ${hash}`);
  return { hash, rc, windowTx: h };
}

/** The batch (and withdrawal) that carries this run's exit, from our own replay; null before it is batched. */
async function locate(s) {
  const tip = await new Replayer(ROLLUP, { ours: new Set() }).sync();
  let found = null;
  for (const [bi, list] of Object.entries(tip.withdrawals)) {
    const w = list.find((x) => x.recipient === s.exitQor && String(x.amount) === s.amountUqor);
    if (w) found = { bi: Number(bi), w };
  }
  return { found, tip };
}

const cmds = {
  async deploy() {
    const st = await settler();
    if (st.exitVault) { console.log(`already deployed: ${st.exitVault}`); return; }
    const art = ARTIFACT_EXIT();
    const q = await quorumKeys();
    const members = q.map((m) => m.member);
    const h = await openWindow(st, { blocks: 300, maxTxs: 1, maxValueUqor: 3_000_000 });
    console.log(`  ok  EVM window for the deploy  ${explorerTx(h)}`);
    log({ kind: "tx", what: "open EVM window for the vault deploy (hybrid-signed, 1 tx)", hash: h });
    await waitBlocks(3);
    const hash = await walletFor(st).deployContract({ abi: art.abi, bytecode: art.bytecode, args: [CHAIN, ROLLUP, members, 2n, getAddress(st.evm), FEE_BPS], gas: 8_000_000n });
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error(`vault deploy reverted: ${hash}`);
    saveSettler({ exitVault: rc.contractAddress, exitVaultDeployTx: hash });
    save({ vault: rc.contractAddress, deployTx: hash, members, threshold: 2, lp: st.evm, feeBps: FEE_BPS });
    stamp("deployed");
    console.log(`  ok  BergwachtExitVault at ${rc.contractAddress}  evm tx ${hash}`);
    log({ kind: "evm", what: "deploy BergwachtExitVault", hash, contract: rc.contractAddress });
  },

  // LP reserve: a plain bank send to the vault's address (the vault's EVM balance is the unified balance).
  async fund(amount = "1") {
    const { st, address } = await vaultCtx();
    const w = await wallet("operator");
    const to = hexToBech32(address.slice(2).toLowerCase(), "qor");
    const res = await w.bankSend(to, [{ denom: "uqor", amount: String(parseQor(amount)) }], { fee: "auto" });
    check(res, `operator → vault reserve ${amount} QOR`);
    await waitBlocks(2);
    const bal = await publicClient.getBalance({ address });
    console.log(`  vault EVM balance: ${bal} wei`);
    save({ fundTx: res.transactionHash }); stamp("funded"); void st;
  },

  // The user withdraws on L2 to the vault's CREATE2 exit address for ana's payout address.
  async request(amount = "0.3") {
    const { address, abi } = await vaultCtx();
    const payout = hex0x(loadAccount("ana").address);
    const exitAddr = await publicClient.readContract({ address, abi, functionName: "exitAddressOf", args: [payout] });
    const exitQor = hexToBech32(exitAddr.slice(2).toLowerCase(), "qor");
    const rp = new Replayer(ROLLUP, { ours: new Set() });
    const pv = await rp.preview();
    const nonce = pv.ledger.get(l2Keys("ana").accountId).nonce;
    const l2 = signQledgerTx({ chainId: CHAIN, rollupId: ROLLUP, ...l2Keys("ana"), nonce, recipient: exitQor, amount: parseQor(amount) });
    const txBytes = encodeQledgerTx(l2);
    const recipients = await recipientsFromChain(rest, [loadAccount("ana").address, loadAccount("auditor").address]);
    const post = sealInstruction({ chainId: CHAIN, rollupId: ROLLUP, txBytes, recipients, body: { ref: "FX-LIVE-261", memo: "instant exit via vault", payer: "ana", payee: payout } });
    const w = await wallet("ana");
    const poster = loadAccount("ana").address;
    const res = await w.signAndBroadcast([postRollupDataMsg({ poster, rollupId: ROLLUP, data: post }), postRollupDataMsg({ poster, rollupId: ROLLUP, data: txBytes })], "auto");
    check(res, `ana withdraws ${amount} QOR on L2 to the vault exit address ${short(exitQor)} (sealed instruction + L2 tx)`);
    save({ attestTx: null, frontTx: null, withdrawTx: null, sweepTx: null, batchIndex: null, replay: null, times: {}, payout, exitAddress: exitAddr, exitQor, amountUqor: String(parseQor(amount)), requestTx: res.transactionHash, l2Nonce: String(nonce) });
    stamp("requested");
    console.log("  next: node bin/bergwacht.mjs batch   (operator submits the batch), then attest");
  },

  // Each quorum member replays the batches itself, and signs only a withdrawal that executed in a batch whose root it reproduces.
  async attest() {
    const s = load();
    if (!s.exitQor) throw new Error("request first");
    const { found, tip } = await locate(s);
    if (!found) throw new Error("no executed withdrawal to the exit address in any batch yet: run bergwacht batch first");
    const batch = await rest.getBatch(ROLLUP, found.bi);
    const ours = bytesToHex(tip.ledgerAt.get(found.bi).root());
    const chainRoot = String(batch.stateRoot).toLowerCase().replace(/^0x/, "");
    if (ours !== chainRoot) throw new Error(`our replay root ${ours} differs from batch ${found.bi}'s ${chainRoot}: nothing signed`);
    const deadline = Math.floor(Date.now() / 1000) + 3 * 3600;
    const claim = { batchIndex: found.bi, stateRoot: chainRoot, withdrawalIndex: Number(found.w.index), amountUqor: BigInt(s.amountUqor), exitAddress: s.exitAddress.slice(2).toLowerCase(), deadline };
    const { address } = await vaultCtx();
    const target = { evmChainId: EVM_CHAIN_ID_DIANA, vault: address, chainId: CHAIN, rollupId: ROLLUP };
    const msgs = [];
    const w = await wallet("auditor");
    const poster = loadAccount("auditor").address;
    for (const m of await quorumKeys()) {
      for (const p of attestationPosts({ vault: address, member: m.member, claims: [signExitClaim(target, m.secretKey, claim)] })) msgs.push(postRollupDataMsg({ poster, rollupId: ROLLUP, data: p }));
    }
    const res = await w.signAndBroadcast(msgs, "auto");
    check(res, `quorum (2 ML-DSA-87 attestations of exit batch ${found.bi} #${found.w.index}) posted to the inbox`);
    save({ batchIndex: found.bi, withdrawalIndex: Number(found.w.index), stateRoot: chainRoot, deadline, attestTx: res.transactionHash, batchStatusAtAttest: batch.status });
    stamp("attested");
  },

  // The relayer: reads the inbox, checks the vault's flag, fronts. Safe to run again and again.
  async front() {
    const s = load();
    const { st, address, abi } = await vaultCtx();
    if (s.batchIndex == null) throw new Error("attest first");
    const batch = await rest.getBatch(ROLLUP, s.batchIndex);
    const head = (await rest.getInbox(ROLLUP)).headSequence;
    const entries = await entriesBetween(ROLLUP, 0, Number(head));
    const quorum = await publicClient.readContract({ address, abi, functionName: "quorum" });
    const threshold = Number(await publicClient.readContract({ address, abi, functionName: "threshold" }));
    const q = await quorumKeys();
    const memberKeys = new Map(q.map((m) => [m.member.slice(2).toLowerCase(), bytesToHex(m.publicKey)]));
    const claim = { batchIndex: s.batchIndex, stateRoot: s.stateRoot, withdrawalIndex: s.withdrawalIndex, amountUqor: BigInt(s.amountUqor), exitAddress: s.exitAddress.slice(2).toLowerCase(), deadline: s.deadline };
    const balBefore = await publicClient.getBalance({ address: s.payout });
    const chain = {
      isFronted: (id) => publicClient.readContract({ address, abi, functionName: "fronted", args: [id] }),
      front: async ({ exit, signers, sigs }) => {
        const r = await evmCall("front", [exit, signers, sigs.map((x) => `0x${bytesToHex(x)}`)], { gas: 6_000_000n });
        save({ frontTx: r.hash, frontWindowTx: r.windowTx, frontBatchStatus: batch.status, frontGas: String(r.rc.gasUsed) });
        stamp("fronted");
        log({ kind: "evm", what: `vault front: batch ${s.batchIndex} withdrawal #${s.withdrawalIndex} paid before finality`, hash: r.hash, gas: String(r.rc.gasUsed) });
        return { txHash: r.hash };
      },
    };
    const out = await relayOnChain({ chain, inbox: entries, claim, batch, payout: s.payout, quorum, memberKeys, threshold, vault: address, chainId: CHAIN, rollupId: ROLLUP });
    const balAfter = await publicClient.getBalance({ address: s.payout });
    console.log(JSON.stringify({ ...out, batchStatus: batch.status, payoutBalanceDeltaWei: String(balAfter - balBefore) }, null, 1));
    void st;
  },

  // After finality: anyone executes the withdrawal (Merkle proof) to the exit address.
  async pay() {
    const s = load();
    const batch = await rest.getBatch(ROLLUP, s.batchIndex);
    if (!isFinal(batch.status)) { console.log(`batch ${s.batchIndex} is ${batch.status}: wait for the challenge window`); return; }
    const rp = new Replayer(ROLLUP, { ours: new Set() });
    const tip = await rp.sync();
    const list = tip.withdrawals[String(s.batchIndex)].map((w) => ({ index: BigInt(w.index), recipient: w.recipient, amount: BigInt(w.amount) }));
    const i = list.findIndex((w) => String(w.index) === String(s.withdrawalIndex));
    const proof = qledgerWithdrawalProof(CHAIN, ROLLUP, list, i);
    const input = { rollupId: ROLLUP, batchIndex: s.batchIndex, withdrawalIndex: list[i].index, recipient: list[i].recipient, denom: "uqor", amount: list[i].amount, proof };
    const tx = await connect("operator");
    const res = await tx.executeWithdrawal(input, { fee: "auto" });
    check(res, `operator executes withdrawal #${s.withdrawalIndex} of batch ${s.batchIndex} to the exit address ${short(s.exitQor)} (Merkle proof)`);
    save({ withdrawTx: res.transactionHash, batchStatusAtPay: batch.status }); stamp("withdrawn");
  },

  async sweep() {
    const s = load();
    const { address, abi } = await vaultCtx();
    const chain = {
      exitBalance: () => publicClient.getBalance({ address: s.exitAddress }),
      owed: (p) => publicClient.readContract({ address, abi, functionName: "owed", args: [p] }),
      sweep: async (p) => {
        const r = await evmCall("sweep", [p], { gas: 3_000_000n });
        save({ sweepTx: r.hash, sweepGas: String(r.rc.gasUsed) }); stamp("swept");
        log({ kind: "evm", what: "vault sweep: the exit address repays the LP advance", hash: r.hash, gas: String(r.rc.gasUsed) });
        return { txHash: r.hash };
      },
    };
    console.log(JSON.stringify(await sweepOnChain({ chain, payout: s.payout }), (k, v) => (typeof v === "bigint" ? String(v) : v), 1));
  },

  // evidence/exit-vault-live-diana.json: hashes, UTC timestamps, balances. No keys, no mnemonics.
  async report(name = "exit-vault-live-diana.json") {
    const s = load();
    const { address, abi } = await vaultCtx();
    const rd = (functionName, args = []) => publicClient.readContract({ address, abi, functionName, args });
    const b = await rest.getBatch(ROLLUP, s.batchIndex);
    const ev = (t) => (t ? explorerTx(t.replace(/^0x/, "")) : undefined);
    const out = {
      what: "automated fast exit on qorechain-diana: BergwachtExitVault fronts a withdrawal before batch finality, the normal withdrawal lands after finality, one sweep repays the LP advance (#261)",
      rollup: ROLLUP, vault: address, quorum: s.members, threshold: s.threshold, lp: s.lp, feeBps: s.feeBps,
      payout: s.payout, exitAddress: s.exitAddress, exitAddressQor: s.exitQor, amountUqor: s.amountUqor,
      batch: { index: s.batchIndex, withdrawalIndex: s.withdrawalIndex, stateRoot: s.stateRoot, status: b.status, submittedTimeUnix: b.submittedTime, submittedAtUtc: new Date(Number(b.submittedTime) * 1000).toISOString(), finalizedAtHeight: b.finalizedAt },
      statusWhenFronted: s.frontBatchStatus,
      times: s.times,
      txs: {
        vaultDeploy: s.deployTx, reserveFund: ev(s.fundTx), l2WithdrawalRequest: ev(s.requestTx), attestations: ev(s.attestTx),
        front: s.frontTx, withdrawalExecuted: ev(s.withdrawTx), sweep: s.sweepTx,
      },
      gas: { front: s.frontGas, sweep: s.sweepGas },
      payoutPaidAtFrontWei: s.payoutDeltaAtFrontWei,
      final: { vaultBalanceWei: String(await publicClient.getBalance({ address })), totalOwedWei: String(await rd("totalOwed")), owedPayoutWei: String(await rd("owed", [s.payout])), exitAddressBalanceWei: String(await publicClient.getBalance({ address: s.exitAddress })) },
      replay: s.replay,
      runTrace: s.runTrace,
    };
    const f = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "evidence", name);
    writeFileSync(f, JSON.stringify(out, null, 2) + "\n");
    console.log(`wrote ${f}`);
  },

  // The unattended relayer: one loop, no hand steps. The user's request and the operator's batch are
  // other roles; everything after them (attest, front, pay, sweep) is decided by nextStep.
  async run(intervalSec = "20", maxMin = "120") {
    const t0 = Date.now();
    const trace = [];
    for (;;) {
      const s = load();
      const { found } = await locate(s);
      let batchFinal = false, fronted = Boolean(s.frontTx);
      if (found) {
        batchFinal = isFinal((await rest.getBatch(ROLLUP, found.bi)).status);
        const { address, abi } = await vaultCtx();
        const id = await (await import("../src/exit-relayer.mjs")).exitIdOf(found.bi, (await rest.getBatch(ROLLUP, found.bi)).stateRoot, found.w.index);
        fronted = fronted || (await publicClient.readContract({ address, abi, functionName: "fronted", args: [id] }));
      }
      const step = nextStep({ inBatch: Boolean(found), attested: Boolean(s.attestTx), fronted, withdrawn: Boolean(s.withdrawTx), swept: Boolean(s.sweepTx), batchFinal });
      if (step !== "wait-for-batch" && step !== "wait-for-finality") { console.log(`[${new Date().toISOString()}] step: ${step}`); trace.push({ at: new Date().toISOString(), step }); save({ runTrace: trace }); }
      if (step === "done") return;
      if (step === "attest") await cmds.attest();
      else if (step === "front") await cmds.front();
      else if (step === "pay") { await cmds.pay(); await waitBlocks(2); }
      else if (step === "sweep") await cmds.sweep();
      if (Date.now() - t0 > Number(maxMin) * 60000) throw new Error("run: time limit");
      await new Promise((r) => setTimeout(r, Number(intervalSec) * 1000));
    }
  },

  async status() {
    const s = load();
    const { address, abi } = await vaultCtx();
    const rd = (functionName, args = []) => publicClient.readContract({ address, abi, functionName, args });
    const out = {
      vault: address, vaultBalanceWei: String(await publicClient.getBalance({ address })), totalOwedWei: String(await rd("totalOwed")),
      ...(s.payout ? { owedPayoutWei: String(await rd("owed", [s.payout])), payoutBalanceWei: String(await publicClient.getBalance({ address: s.payout })), exitAddressBalanceWei: String(await publicClient.getBalance({ address: s.exitAddress })) } : {}),
      ...(s.batchIndex != null ? { batch: s.batchIndex, batchStatus: (await rest.getBatch(ROLLUP, s.batchIndex)).status } : {}),
      state: s,
    };
    console.log(JSON.stringify(out, null, 1));
    void qor; void parseEventLogs;
  },
};

const [cmd, ...args] = process.argv.slice(2);
if (!cmds[cmd]) { console.log("usage: node scripts/fastexit-live.mjs deploy|fund|request|attest|front|pay|sweep|run|report|status"); process.exit(1); }
try { await cmds[cmd](...args); process.exit(0); } catch (e) { console.error(`error: ${e.message}`); process.exit(1); }
