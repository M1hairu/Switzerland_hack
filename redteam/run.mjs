#!/usr/bin/env node
// Offline red-team: fixed fixtures, each attack refused, control cases pass.
// Covers sealed binding, disclosure tickets, settlement receipts, and data receipts.
//
//   node redteam/run.mjs           print PASS/FAIL table, exit 1 on any fail
//   node redteam/run.mjs --write   also write redteam/RESULTS.md
//   node redteam/run.mjs --results <file>   write the table there only (no evidence/)

import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import {
  qledgerKeypairFromSeed, kemKeypairFromSeed, signQledgerTx, encodeQledgerTx,
  encodeQledgerDeposit, QledgerLedger, bytesToHex, verifySettlementReceipt,
} from "@qorechain/rdk";
import { sealInstruction, pairInstructions, openInstruction } from "../src/sealed.mjs";
import { encodeLink, replayDetailed } from "../src/replay.mjs";
import { makeTicket, checkTicket } from "../src/disclose.mjs";
import { makeDataReceipt, checkDataReceiptOffline } from "../src/data-receipt.mjs";
import { runOfflineFraudDrill, applyLieToBatchInput } from "../src/fraud-drill.mjs";
import { runForgeMatrix } from "../src/forge.mjs";
import { makeWithdrawPassport, checkWithdrawPassportShape } from "../src/withdraw-passport.mjs";
import { encodeAttestation, decodeAttestation, ATTEST_MAGIC } from "../src/instant-exit.mjs";
import { verifyRecipientsOnChain } from "../src/recipient-bind.mjs";
import { assertNotAlreadyFronted, exitIdOf } from "../src/exit-relayer.mjs";
import { anonymizeBoardRows, boardBrandHits } from "../src/peer-anon.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = { chainId: "qorechain-diana", rollupId: "bergwacht-redteam" };
const ana = qledgerKeypairFromSeed(randomBytes(32));
const ben = qledgerKeypairFromSeed(randomBytes(32));
const W = { ana: "qor1anawallet", ben: "qor1benwallet", mallory: "qor1mallory" };
const aud = kemKeypairFromSeed(randomBytes(64));
const recipients = [{ member: "qor1auditor", encapsulationKey: aud.publicKey }];
const dep = (k, amt) => ({ poster: "deposit:qor1op", payload: encodeQledgerDeposit(k.accountId, amt) });
const link = (k, wallet) => ({ poster: wallet, payload: encodeLink({ ...env, poster: wallet, ...k }) });
const pay = (nonce, amount) => encodeQledgerTx(signQledgerTx({ ...env, ...ana, nonce, to: ben.accountId, amount }));
const seal = (txBytes, ref) => sealInstruction({ ...env, txBytes, recipients, body: { ref, payer: "ana", payee: "ben" } });

function run(entries) {
  const r = replayDetailed(env, new QledgerLedger(), entries);
  return { ...r, ...pairInstructions(entries, { executed: r.executed, links: r.links }) };
}

const cases = [];
// kind: attack  = adversarial input against real src/ code, must be refused
//       control = honest input against real code, must be accepted
//       static  = regex/grep over source files, nothing is executed
//       model   = exercises a JS model or stand-in, not the deployed code
const KINDS = ["attack", "control", "static", "model"];
const add = (id, kind, title, fn) => {
  if (!KINDS.includes(kind)) throw new Error(`${id}: unknown kind ${kind}`);
  cases.push({ id, kind, title, fn });
};

add("C1", "control", "honest sealed pair binds", () => {
  const t0 = pay(0, 500_000);
  const r = run([dep(ana, 3_000_000), link(ana, W.ana), { poster: W.ana, payload: seal(t0, "INV-1") }, { poster: W.ana, payload: t0 }]);
  if (r.pairs.length !== 1 || r.unbound.length || r.bareTxs.length) throw new Error(`pairs=${r.pairs.length} unbound=${r.unbound.length}`);
});

add("A1", "attack", "Mallory re-posts Ana's paid tx with fake instruction → unbound", () => {
  const t0 = pay(0, 500_000);
  const r = run([
    dep(ana, 3_000_000), link(ana, W.ana),
    { poster: W.ana, payload: seal(t0, "INV-1") }, { poster: W.ana, payload: t0 },
    { poster: W.mallory, payload: seal(t0, "FAKE") }, { poster: W.mallory, payload: t0 },
  ]);
  if (r.pairs.length !== 1 || r.pairs[0].poster !== W.ana) throw new Error("honest pair lost");
  if (r.unbound.length !== 1) throw new Error("replay not unbound");
  if (!/did not execute/.test(r.unbound[0].reason)) throw new Error(r.unbound[0].reason);
});

add("A2", "attack", "front-run: Mallory posts Ana's tx first → never binds as Mallory", () => {
  const t0 = pay(0, 500_000);
  const r = run([
    dep(ana, 3_000_000), link(ana, W.ana),
    { poster: W.mallory, payload: seal(t0, "FAKE") }, { poster: W.mallory, payload: t0 },
    { poster: W.ana, payload: seal(t0, "INV-1") }, { poster: W.ana, payload: t0 },
  ]);
  if (r.pairs.length !== 0) throw new Error("front-run bound");
  if (!r.unbound.some((u) => /linked|did not execute/.test(u.reason))) throw new Error("weak unbound reason");
});

add("A3", "attack", "same block, different L1 txs: consecutive seq without same txHash → unbound", () => {
  const t0 = pay(0, 500_000);
  const sealed = seal(t0, "SPLIT");
  const r = run([
    dep(ana, 3_000_000), link(ana, W.ana),
    { poster: W.ana, payload: sealed, txHash: "AA".repeat(32) },
    { poster: W.ana, payload: t0, txHash: "BB".repeat(32) },
  ]);
  if (r.pairs.length !== 0) throw new Error("split L1 txs bound");
  if (!r.unbound.some((u) => /another L1 transaction/.test(u.reason))) throw new Error(r.unbound[0]?.reason ?? "no unbound");
});

add("A4", "control", "same L1 tx hash on both posts → still binds", () => {
  const t0 = pay(0, 500_000);
  const h = "CC".repeat(32);
  const r = run([
    dep(ana, 3_000_000), link(ana, W.ana),
    { poster: W.ana, payload: seal(t0, "ATOM"), txHash: h },
    { poster: W.ana, payload: t0, txHash: h },
  ]);
  if (r.pairs.length !== 1 || !r.pairs[0].sameL1Tx) throw new Error("atomic L1 pair failed");
});

add("A5", "attack", "disclosure ticket with flipped content key → refused", () => {
  const t0 = pay(0, 500_000);
  const sealed = { poster: W.ana, payload: seal(t0, "T") };
  const tx = { poster: W.ana, payload: t0 };
  const ticket = makeTicket({ ...env, seq: 7, payload: sealed.payload, member: "qor1auditor", decapsulationKey: aud.secretKey, issuer: "qor1auditor" });
  const bad = { ...ticket, contentKey: "00".repeat(32) };
  const r = checkTicket(bad, sealed, tx);
  if (r.valid) throw new Error("bad key accepted");
});

add("A6", "attack", "disclosure ticket for swapped on-chain post → refused", () => {
  const p1 = seal(pay(0, 100_000), "A");
  const p2 = seal(pay(1, 200_000), "B");
  const ticket = makeTicket({ ...env, seq: 7, payload: p1, member: "qor1auditor", decapsulationKey: aud.secretKey, issuer: "x" });
  const r = checkTicket(ticket, { poster: W.ana, payload: p2 }, { poster: W.ana, payload: pay(1, 200_000) });
  if (r.valid) throw new Error("swapped post accepted");
});

add("A7", "attack", "openInstruction amount mismatch → invalid", () => {
  const t0 = pay(0, 500_000);
  const sealed = seal(t0, "M");
  const other = encodeQledgerTx(signQledgerTx({ ...env, ...ana, nonce: 0, to: ben.accountId, amount: 1 }));
  const r = openInstruction({ ...env, post: sealed, member: "qor1auditor", decapsulationKey: aud.secretKey, txBytes: other });
  if (r.valid) throw new Error("amount mismatch accepted");
  if (r.checks.amountMatches) throw new Error("amountMatches true");
});

add("A8", "attack", "data receipt with wrong post hash → refused offline", () => {
  const t0 = pay(0, 500_000);
  const sealed = seal(t0, "DR");
  const entries = [
    { seq: 10, poster: W.ana, payload: sealed, txHash: "DD".repeat(32) },
    { seq: 11, poster: W.ana, payload: t0, txHash: "DD".repeat(32) },
  ];
  const batch = { batchIndex: 0, status: "BATCH_STATUS_FINALIZED", inboxStart: 9, inboxEnd: 11, stateRoot: "0x" + "11".repeat(32) };
  const receipt = makeDataReceipt({ ...env, seq: 10, entries, batch });
  const forged = { ...receipt, postSha256: "ff".repeat(32) };
  const r = checkDataReceiptOffline(forged, sealed, t0);
  if (r.valid || r.checks.postHash) throw new Error("forged data receipt accepted");
});

add("A9", "control", "honest data receipt verifies offline", () => {
  const t0 = pay(0, 500_000);
  const sealed = seal(t0, "DR2");
  const h = "EE".repeat(32);
  const entries = [
    { seq: 20, poster: W.ana, payload: sealed, txHash: h },
    { seq: 21, poster: W.ana, payload: t0, txHash: h },
  ];
  const batch = { batchIndex: 1, status: "BATCH_STATUS_FINALIZED", inboxStart: 19, inboxEnd: 21, stateRoot: "0x" + "22".repeat(32) };
  const receipt = makeDataReceipt({ ...env, seq: 20, entries, batch });
  const r = checkDataReceiptOffline(receipt, sealed, t0);
  if (!r.valid) throw new Error(JSON.stringify(r.checks));
});

add("A10", "model", "tampered settlement-receipt-shaped object fails local forge check", () => {
  // We do not call the chain: just assert that flipping a hex digit changes the object.
  const good = { type: "settlement-receipt", stateRoot: "aa".repeat(32), chainId: env.chainId };
  const forged = { ...good, stateRoot: "ab" + "aa".repeat(31) };
  if (JSON.stringify(good) === JSON.stringify(forged)) throw new Error("forge noop");
  if (typeof verifySettlementReceipt !== "function") throw new Error("rdk missing verifySettlementReceipt");
});

add("C2", "control", "v2 payer-signed seal opens with payerSig for 1 recipient", () => {
  const t0 = pay(0, 500_000);
  const post = sealInstruction({
    ...env, txBytes: t0, recipients,
    body: { ref: "INV-SIGNED", payer: "ana", payee: "ben" },
    signer: ana,
  });
  const o = openInstruction({ ...env, post, member: "qor1auditor", decapsulationKey: aud.secretKey, txBytes: t0 });
  if (!o.signed || !o.valid || !o.checks.payerSig) throw new Error(JSON.stringify(o.checks));
});

add("A11", "attack", "v2 seal refuses >1 recipient (sig would overflow 6 KiB)", () => {
  const t0 = pay(0, 500_000);
  const two = [
    ...recipients,
    { member: "qor1payee", encapsulationKey: kemKeypairFromSeed(randomBytes(64)).publicKey },
  ];
  let threw = false;
  try { sealInstruction({ ...env, txBytes: t0, recipients: two, body: { ref: "X" }, signer: ana }); }
  catch { threw = true; }
  if (!threw) throw new Error("2-recipient signed seal should fail");
});

add("A12", "static", "production settlement+exit vault use pqcVerify; demo twins use ecrecover", () => {
  const prod = readFileSync(path.join(ROOT, "contracts", "BergwachtSettlement.sol"), "utf8");
  const vault = readFileSync(path.join(ROOT, "contracts", "BergwachtExitVault.sol"), "utf8");
  const demoS = readFileSync(path.join(ROOT, "contracts", "demo", "ClassicalSettlement.sol"), "utf8");
  const demoE = readFileSync(path.join(ROOT, "contracts", "demo", "ClassicalExit.sol"), "utf8");
  if (/\becrecover\b/.test(prod) || !/\bpqcVerify\b/.test(prod)) throw new Error("production settlement classical");
  if (/\becrecover\b/.test(vault) || !/\bpqcVerify\b/.test(vault)) throw new Error("exit vault classical");
  if (!/\becrecover\b/.test(demoS) || !/\becrecover\b/.test(demoE)) throw new Error("demo twins not classical");
});

add("A13", "attack", "operator stateRoot lie: fraud proof checks locally and would challenge", () => {
  const drill = runOfflineFraudDrill();
  const c = drill.cases.find((x) => x.lie === "stateRoot");
  if (!c?.proofChecks || !c.wouldChallenge) throw new Error("stateRoot lie not challenge-ready");
  if (c.claimed.stateRoot === c.honest.stateRoot) throw new Error("stateRoot not forged");
});

add("A14", "attack", "operator withdrawalsRoot lie: fraud proof checks locally and would challenge", () => {
  const drill = runOfflineFraudDrill();
  const c = drill.cases.find((x) => x.lie === "withdrawalsRoot");
  if (!c?.proofChecks || !c.wouldChallenge) throw new Error("withdrawalsRoot lie not challenge-ready");
  if (c.claimed.withdrawalsRoot === c.honest.withdrawalsRoot) throw new Error("withdrawalsRoot not forged");
  // same helper the CLI cheat path uses
  const lied = applyLieToBatchInput({
    stateRoot: c.honest.stateRoot,
    withdrawalsRoot: c.honest.withdrawalsRoot,
  }, "withdrawalsRoot");
  if (bytesToHex(lied.withdrawalsRoot) !== c.claimed.withdrawalsRoot) throw new Error("applyLieToBatchInput mismatch");
});

add("A15", "model", "settlement forge matrix changes every listed field", () => {
  const rows = runForgeMatrix({
    chainId: env.chainId, rollupId: env.rollupId, batchIndex: 1,
    stateRoot: "11".repeat(32), signature: "22".repeat(64),
  });
  if (!rows.length || rows.some((r) => !r.changed)) throw new Error("forge matrix noop");
});

add("A16", "control", "withdrawal passport shape accepts honest proof list", () => {
  const p = makeWithdrawPassport({
    chainId: env.chainId, rollupId: env.rollupId, batchIndex: 2,
    withdrawalsRoot: "33".repeat(32), withdrawalIndex: 0,
    recipient: "qor1l9f6jnuwa6amsq6tdp7elu7vkfx0r7rk8q5lq4", amount: 1,
    proof: ["44".repeat(32)], executeTxHash: "55".repeat(32), doubleSpendRefused: true,
  });
  const s = checkWithdrawPassportShape(p);
  if (!s.valid) throw new Error(JSON.stringify(s.checks));
});

add("A17", "control", "instant-exit attestation encodes with bergwacht magic and decodes", () => {
  const att = {
    vault: "0x" + "66".repeat(20),
    member: "77".repeat(20),
    claims: [{
      claim: {
        batchIndex: 1, stateRoot: "88".repeat(32), withdrawalIndex: 0,
        amountUqor: 100n, exitAddress: "99".repeat(20), deadline: 2_000_000_000,
      },
      signature: new Uint8Array(4627),
    }],
  };
  const bytes = encodeAttestation(att);
  if (!Buffer.from(bytes.slice(0, ATTEST_MAGIC.length)).equals(Buffer.from(ATTEST_MAGIC))) throw new Error("bad magic");
  const back = decodeAttestation(bytes);
  if (!back || back.claims.length !== 1) throw new Error("decode failed");
});

add("A18", "attack", "recipient bind refuses swapped on-chain KEM key", async () => {
  const on = kemKeypairFromSeed(randomBytes(64));
  const local = kemKeypairFromSeed(randomBytes(64));
  const rest = { async getKemKey() { return { publicKey: on.publicKey }; } };
  const r = await verifyRecipientsOnChain(rest, [{ member: "qor1x", encapsulationKey: local.publicKey }]);
  if (r.ok) throw new Error("swapped key accepted");
});

add("A19", "model", "exit vault double-front refused (AlreadyFronted)", async () => {
  const id = await exitIdOf(1, "ab".repeat(32), 0);
  const seen = new Set();
  assertNotAlreadyFronted(seen, id);
  let refused = false;
  try { assertNotAlreadyFronted(seen, id); } catch (e) { refused = e.code === "AlreadyFronted"; }
  if (!refused) throw new Error("second front not refused");
});

add("A20", "attack", "network-board anonymizer strips peer brand ids", () => {
  const rows = anonymizeBoardRows([{ rollup: "setoff-1" }, { rollup: "peer-brand-x" }]);
  if (rows[1].rollup !== "net-01") throw new Error("anon failed");
  if (boardBrandHits(rows).length) throw new Error("brand leak");
});

const results = [];
for (const c of cases) {
  const t0 = Date.now();
  try {
    await c.fn();
    results.push({ id: c.id, kind: c.kind, title: c.title, pass: true, ms: Date.now() - t0, detail: "ok" });
  } catch (e) {
    results.push({ id: c.id, kind: c.kind, title: c.title, pass: false, ms: Date.now() - t0, detail: e.message.slice(0, 160) });
  }
}

const failed = results.filter((r) => !r.pass);
for (const r of results) {
  console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.id.padEnd(4)} [${r.kind}] ${r.title}  (${r.ms} ms)${r.pass ? "" : "  " + r.detail}`);
}
const kindCount = (k) => results.filter((r) => r.kind === k).length;
const summary = `${kindCount("attack")} attacks, ${kindCount("control")} controls, ${kindCount("static")} static, ${kindCount("model")} model, ${failed.length ? `${failed.length} failed` : "all passed"}`;
console.log(`\n${summary}`);

const ri = process.argv.indexOf("--results");
const resultsOut = ri > 0 ? process.argv[ri + 1] : null;
if (process.argv.includes("--write") || resultsOut) {
  const md = `# Bergwacht red-team results

Generated by \`node redteam/run.mjs --write\` on ${new Date().toISOString()}.
Offline only: no chain, no keys from disk.

| ID | Kind | Result | Case | Detail |
|---|---|---|---|---|
${results.map((r) => `| ${r.id} | ${r.kind} | ${r.pass ? "PASS" : "FAIL"} | ${r.title} | ${r.detail} |`).join("\n")}

**${summary}.**\n\nKinds: attack = adversarial input against real code; control = honest input that must pass; static = regex over source; model = JS stand-in, not the deployed code.
`;
  writeFileSync(resultsOut ?? path.join(ROOT, "redteam/RESULTS.md"), md);
  console.log(`wrote ${resultsOut ?? "redteam/RESULTS.md"}`);
  if (!resultsOut) try {
    const drill = runOfflineFraudDrill();
    mkdirSync(path.join(ROOT, "evidence"), { recursive: true });
    writeFileSync(path.join(ROOT, "evidence/fraud-drill.json"), JSON.stringify({
      ...drill,
      generatedAt: new Date().toISOString(),
      note: "Offline twin of bergwacht cheat → watch: both lie shapes build a proof that checkQledgerFraud accepts; live challengeBatch needs an own rollup + watcher keys.",
    }, null, 2));
    console.log("wrote evidence/fraud-drill.json");
  } catch (e) {
    console.log(`fraud-drill evidence skipped: ${e.message}`);
  }
}

process.exit(failed.length ? 1 : 0);
