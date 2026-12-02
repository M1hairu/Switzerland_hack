#!/usr/bin/env node
// Bundle one real batch into a portable proof bundle (#216). Read-only: every chain access is a
// REST GET to the public QoreChain testnet endpoint; no transaction, no key.
//
//   node scripts/proof-bundle.mjs <rollupId> <batchIndex> [out.json]
//   node scripts/proof-bundle.mjs bergwacht-1 8      → evidence/proof-bundle-bergwacht-1-batch8.json
//
// The pre-state is rebuilt from genesis: batches 0..N-1 are re-executed from their inbox posts
// (each range checked against the chain's inbox accumulator by src/inbox.mjs), and each one's
// state root must be the chain's and the next batch's prevStateRoot. Then batch N's posts, the
// accumulator before them, the anchor's settlement receipt (the RDK's buildSettlementReceipt) and
// the creator's registered ML-DSA-87 key go into the bundle. buildProofBundle refuses to write a
// bundle that does not verify.

import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSettlementReceipt, bytesToHex } from "@qorechain/rdk";
import { CHAIN, rdk, rest } from "../src/lib.mjs";
import { entriesBetween, accAt } from "../src/inbox.mjs";
import { replayDetailed, QledgerLedger } from "../src/replay.mjs";
import { buildProofBundle, verifyProofBundle } from "../src/proof-bundle.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [rollupId, indexArg, outArg] = process.argv.slice(2);
const N = Number(indexArg);
if (!rollupId || !Number.isSafeInteger(N) || N < 0) {
  console.error("usage: node scripts/proof-bundle.mjs <rollupId> <batchIndex> [out.json]");
  process.exit(2);
}
const env = { chainId: CHAIN, rollupId };
const lower = (h) => String(h ?? "").toLowerCase();

let ledger = new QledgerLedger();
let inboxEnd = 0;
for (let i = 0; i < N; i++) {
  const b = await rest.getBatch(rollupId, i);
  if (/reject/i.test(String(b.status))) throw new Error(`batch ${i} is ${b.status}: this script follows a rejection-free history only`);
  if (lower(b.prevStateRoot) !== bytesToHex(ledger.root())) throw new Error(`batch ${i}: prevStateRoot ${b.prevStateRoot} is not the replayed root ${bytesToHex(ledger.root())}`);
  if (Number(b.inboxStart) !== inboxEnd) throw new Error(`batch ${i}: inbox starts at ${b.inboxStart}, the previous batch ended at ${inboxEnd}`);
  const r = replayDetailed(env, ledger, await entriesBetween(rollupId, b.inboxStart, b.inboxEnd));
  if (bytesToHex(r.stateRoot) !== lower(b.stateRoot)) throw new Error(`batch ${i}: replay gives ${bytesToHex(r.stateRoot)}, the chain says ${b.stateRoot}`);
  inboxEnd = Number(b.inboxEnd);
  console.error(`batch ${i}: posts ${b.inboxStart + 1}..${b.inboxEnd}, state root ${b.stateRoot.slice(0, 12)}… replayed`);
}

const batch = await rest.getBatch(rollupId, N);
const preState = ledger.accounts().map((a) => ({ id: bytesToHex(a.id), balance: String(a.balance), nonce: String(a.nonce) }));
const entries = await entriesBetween(rollupId, batch.inboxStart, batch.inboxEnd);
const accFrom = await accAt(rollupId, batch.inboxStart);
const anchor = await buildSettlementReceipt({ rest, network: rdk.network }, rollupId, N);
const rollup = await rest.getRollup(rollupId);
const { publicKey } = await rest.getPqcAccount(rollup.creator);

const bundle = buildProofBundle({ chainId: CHAIN, rollupId, batch, accFrom, preState, entries, anchor, creatorPublicKey: publicKey });
const v = verifyProofBundle(bundle);
const out = outArg ?? path.join(ROOT, "evidence", `proof-bundle-${rollupId}-batch${N}.json`);
writeFileSync(out, JSON.stringify(bundle, null, 2) + "\n");
console.log(`${path.relative(ROOT, out)}: ${rollupId} batch ${N} (${batch.status}), posts ${batch.inboxStart + 1}..${batch.inboxEnd}, ` +
  `${preState.length} accounts before, ${v.reexec.withdrawals} withdrawals; ${v.valid ? "VALID" : `NOT VALID: ${v.reason}`} offline (signature ${v.signBytes}); ` +
  `anchor at main-chain height ${anchor.mainChainHeight}`);
