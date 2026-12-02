#!/usr/bin/env node
// #217 live: the operator's wrong root and our watchtower's fraud proof in the SAME tx (authz).
//   node scripts/atomic-drill.mjs --grant   operator grants the watcher MsgSubmitBatch only, 2 h (hybrid tx)
//   node scripts/atomic-drill.mjs           plan + /simulate only (nothing is broadcast)
//   node scripts/atomic-drill.mjs --send    watcher broadcasts [MsgExec{wrong-root batch}, MsgChallengeBatch]
//                                           after a successful simulate, then the operator revokes the grant;
//                                           evidence/atomic-drill-<rollup>-batch<N>.json
// Needs operator + watcher keys in $BERGWACHT_DIR and at least one inbox post not yet in a batch.
// Cost when sent: the operator's slashed bond (it is a drill on our own rollup `bergwacht-1`).

import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StargateClient } from "@cosmjs/stargate";
import { resolveSignBytesVersion } from "@qorechain/sdk";
import { planQledgerBatch, createRdkRegistry, signerFromEnv, pqcKeypairFromEnv, bytesToHex } from "@qorechain/rdk";
import { CHAIN, explorerTx, rdk, rest, loadAccount, waitBlocks, sleep } from "../src/lib.mjs";
import { Replayer } from "../src/watchtower.mjs";
import { accAt } from "../src/inbox.mjs";
import { planAtomicDrill, buildMultiSignerHybridTx, grantSubmitMsg, revokeSubmitMsg } from "../src/atomic-drill.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REST = rdk.network.endpoints.rest;
const id = process.env.BERGWACHT_ROLLUP ?? "bergwacht-1";
const send = process.argv.includes("--send");
const env = { chainId: CHAIN, rollupId: id };

async function account(role) {
  const mnemonic = loadAccount(role).mnemonic;
  const signer = await signerFromEnv({ QORE_MNEMONIC: mnemonic });
  const [a] = await signer.getAccounts();
  const pqc = await pqcKeypairFromEnv(rdk, a.address, { QORE_MNEMONIC: mnemonic });
  const j = await (await fetch(`${REST}/cosmos/auth/v1beta1/accounts/${a.address}`)).json();
  const base = j.account?.base_account ?? j.account;
  return { address: a.address, signer, pqcKeypair: pqc.keypair, accountNumber: BigInt(base.account_number), sequence: BigInt(base.sequence ?? 0) };
}

async function simulate(txBytes) {
  const res = await fetch(`${REST}/cosmos/tx/v1beta1/simulate`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ tx_bytes: Buffer.from(txBytes).toString("base64") }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(`simulate refused: ${j.message ?? JSON.stringify(j).slice(0, 600)}`);
  return BigInt(j.gas_info.gas_used);
}

const balance = async (a) => BigInt((await (await fetch(`${REST}/cosmos/bank/v1beta1/balances/${a}/by_denom?denom=uqor`)).json()).balance.amount);

const operator = await account("operator");
const watcher = await account("watcher");
const r = await rest.getRollup(id);
if (r.creator !== operator.address) throw new Error(`${id} is not operated by our operator`);

const signBytesVersion = await resolveSignBytesVersion({ chainId: CHAIN, rest: REST });
const registry = createRdkRegistry();
async function sendAs(who, messages, memo, gas) {
  const fresh = await account(who.role);
  const { txRawBytes } = await buildMultiSignerHybridTx({
    registry, messages, chainId: CHAIN, signers: [fresh], signBytesVersion, memo,
    fee: { amount: [{ denom: "uqor", amount: String((gas * 15n + 99n) / 100n) }], gas: String(gas) },
  });
  const client = await StargateClient.connect(rdk.network.endpoints.rpc);
  try { return await client.broadcastTx(txRawBytes, 60_000, 1_000); } finally { client.disconnect(); }
}
operator.role = "operator"; watcher.role = "watcher";

if (process.argv.includes("--grant")) {
  const expiration = new Date(Date.now() + 2 * 3600_000);
  const res = await sendAs(operator, [grantSubmitMsg({ granter: operator.address, grantee: watcher.address, expiration })], "bergwacht #217: watcher may submit ONE drill batch for the operator (MsgSubmitBatch only, 2 h)", 300_000n);
  console.log(`grant MsgSubmitBatch → watcher until ${expiration.toISOString()}: code ${res.code} ${explorerTx(res.transactionHash)}`);
  if (res.code !== 0) throw new Error(res.rawLog);
  process.exit(0);
}

const rp = new Replayer(id);
const parent = (await rp.sync()).ledger;
const inbox = await rest.getInbox(id);
const inboxStart = BigInt(inbox.consumedSequence);
if (BigInt(inbox.headSequence) === inboxStart) throw new Error("inbox is empty: post a payment first (bergwacht pay …)");
await waitBlocks(2);
const plan = await planQledgerBatch(rest, { chainId: CHAIN, rollupId: id, submitter: operator.address, ledger: parent.clone() });
const accFrom = await accAt(id, inboxStart);
const d = planAtomicDrill({ env, registry, parent, entries: plan.entries, input: plan.input, inboxStart, accFrom, operator: operator.address, watcher: watcher.address });
console.log(`batch ${plan.input.batchIndex}: ${plan.entries.length} posts (inbox ${inboxStart}→${plan.input.inboxEnd})`);
console.log(`  honest root ${d.honestRoot}`);
console.log(`  lie    root ${bytesToHex(d.lieInput.stateRoot)}   fraud proof ${d.proof.length} B, local check: ${d.proofChecks ? "decides fraud" : "FAILS"}`);
const MEMO = "bergwacht #217 drill: deliberate wrong root (operator, via authz) + our watchtower's fraud proof, one tx";
const { txRawBytes: simBytes } = await buildMultiSignerHybridTx({
  registry, messages: d.messages, chainId: CHAIN, signers: [watcher], signBytesVersion, memo: MEMO,
  fee: { amount: [{ denom: "uqor", amount: "750000" }], gas: "5000000" },
});
const gasUsed = await simulate(simBytes);
console.log(`  simulate: ok, gas used ${gasUsed} (watcher alone, hybrid ${signBytesVersion})`);
if (!send) { console.log("dry run: nothing broadcast (add --send)"); process.exit(0); }

const before = { watcher: await balance(watcher.address), operator: await balance(operator.address), stake: r.stakeAmount, escrow: r.escrowBalance };
const res = await sendAs(watcher, d.messages, MEMO, (gasUsed * 14n) / 10n);
console.log(`  broadcast: code ${res.code} height ${res.height} ${explorerTx(res.transactionHash)}`);
if (res.code !== 0) throw new Error(`refused: ${res.rawLog}`);
await sleep(3000);
const batch = await rest.getBatch(id, plan.input.batchIndex);
const txj = await (await fetch(`${REST}/cosmos/tx/v1beta1/txs/${res.transactionHash}`)).json();
const fu = txj.tx_response.events.find((e) => e.type === "rdk_fraud_upheld");
const fraudUpheld = fu ? Object.fromEntries(fu.attributes.map((x) => [x.key, x.value])) : null;
const r2 = await rest.getRollup(id);
const after = { watcher: await balance(watcher.address), operator: await balance(operator.address), stake: r2.stakeAmount, escrow: r2.escrowBalance };
const rv = await sendAs(operator, [revokeSubmitMsg({ granter: operator.address, grantee: watcher.address })], "bergwacht #217: drill over, grant revoked", 300_000n);
console.log(`  grant revoked: code ${rv.code} ${explorerTx(rv.transactionHash)}`);
if (rv.code !== 0) console.error(`  WARNING: revoke failed (${rv.rawLog}); the grant expires on its own within 2 h`);
const str = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]));
const ev = {
  kind: "bergwacht-atomic-drill", issue: 217, chainId: CHAIN, rollupId: id, tx: res.transactionHash, height: res.height,
  signedBy: watcher.address, signBytesVersion,
  messages: ["MsgExec{MsgSubmitBatch: sequencer = operator, state root with one bit flipped, no anchor}", "MsgChallengeBatch: challenger = watcher, qledger fraud proof"],
  operator: operator.address, watcher: watcher.address, revokeTx: rv.transactionHash,
  batchIndex: String(plan.input.batchIndex), inbox: [String(inboxStart), String(plan.input.inboxEnd)],
  honestRoot: d.honestRoot, lieRoot: bytesToHex(d.lieInput.stateRoot), proofBytes: d.proof.length,
  batchStatusAfter: batch.status, fraudUpheld, before: str(before), after: str(after),
  check: `curl ${REST}/qorechain/rdk/v1/batch/${id}/${plan.input.batchIndex}`,
};
mkdirSync(path.join(ROOT, "evidence"), { recursive: true });
const out = path.join(ROOT, "evidence", `atomic-drill-${id}-batch${plan.input.batchIndex}.json`);
writeFileSync(out, JSON.stringify(ev, null, 2) + "\n");
console.log(`  batch ${plan.input.batchIndex}: ${batch.status}; watcher ${before.watcher} → ${after.watcher} uqor; operator stake ${before.stake} → ${after.stake}`);
console.log(`  evidence: ${path.relative(ROOT, out)}`);
