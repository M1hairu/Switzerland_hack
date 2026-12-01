#!/usr/bin/env node
// Offline integrity pass over evidence/: fastexit JSON shapes, tickets, data-receipts, receipt corpus.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkDataReceiptOffline } from "../src/data-receipt.mjs";
import { checkWithdrawPassportShape } from "../src/withdraw-passport.mjs";
import { c } from "../src/lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EVIDENCE = path.join(ROOT, "evidence");
if (!existsSync(EVIDENCE)) { console.error("no evidence/"); process.exit(1); }

const files = readdirSync(EVIDENCE).filter((f) => f.endsWith(".json"));
let ok = 0, fail = 0, skip = 0;
const rows = [];

for (const f of files.sort()) {
  const p = path.join(EVIDENCE, f);
  let j;
  try { j = JSON.parse(readFileSync(p, "utf8")); } catch (e) {
    rows.push({ file: f, status: "FAIL", note: `json: ${e.message}` }); fail++; continue;
  }
  if (f.startsWith("fastexit-")) {
    const r = j.receipt;
    if (!r?.type || r.type !== "bergwacht-fast-exit" || !r.inboxSeq || !r.l2Tx || !j.mldsa87) {
      rows.push({ file: f, status: "FAIL", note: "missing receipt fields" }); fail++;
    } else {
      rows.push({ file: f, status: "OK", note: `seq ${r.inboxSeq} paid ${r.paid}` }); ok++;
    }
    continue;
  }
  if (f.startsWith("ticket-") && !f.includes("tampered")) {
    if (!j.rollupId || j.seq == null || !j.postSha256) {
      rows.push({ file: f, status: "FAIL", note: "ticket shape" }); fail++;
    } else {
      rows.push({ file: f, status: "OK", note: `seq ${j.seq}` }); ok++;
    }
    continue;
  }
  if (f.includes("tampered")) {
    rows.push({ file: f, status: "SKIP", note: "intentional tamper fixture" }); skip++;
    continue;
  }
  if (f.startsWith("data-receipt-") || j.type === "bergwacht-data-receipt") {
    // Offline check needs the sealed post bytes — if absent, shape-only.
    if (!j.postSha256 || j.seq == null) {
      rows.push({ file: f, status: "FAIL", note: "data-receipt shape" }); fail++;
    } else if (j._postHex) {
      const sealed = Buffer.from(j._postHex, "hex");
      const r = checkDataReceiptOffline(j, sealed, j.t0 ?? 0);
      if (r.valid) { rows.push({ file: f, status: "OK", note: "offline valid" }); ok++; }
      else { rows.push({ file: f, status: "FAIL", note: JSON.stringify(r.checks) }); fail++; }
    } else {
      rows.push({ file: f, status: "OK", note: `shape ok · sha ${String(j.postSha256).slice(0, 12)}…` }); ok++;
    }
    continue;
  }
  if (f.startsWith("receipt-") || j.stateRoot) {
    if (!j.stateRoot || j.batchIndex == null) {
      rows.push({ file: f, status: "FAIL", note: "settlement receipt shape" }); fail++;
    } else {
      rows.push({ file: f, status: "OK", note: `batch ${j.batchIndex} root ${String(j.stateRoot).slice(0, 12)}…` }); ok++;
    }
    continue;
  }
  if (f.startsWith("coverage-")) {
    rows.push({ file: f, status: "OK", note: "coverage receipt" }); ok++;
    continue;
  }
  if (f === "fraud-drill.json" || j.type === "bergwacht-fraud-drill") {
    if (!Array.isArray(j.cases) || j.cases.length < 2 || !j.cases.every((c) => c.proofChecks)) {
      rows.push({ file: f, status: "FAIL", note: "fraud-drill incomplete" }); fail++;
    } else {
      rows.push({ file: f, status: "OK", note: `${j.cases.length} lies proof-ready · proof ${j.proofLen} B` }); ok++;
    }
    continue;
  }
  if (f === "network-board.json") {
    const n = j.rows?.length ?? 0;
    const brands = (j.rows ?? []).filter((r) => /vigil|veil|wicket|hush|augury|cloister|sdiqt/i.test(r.rollup ?? ""));
    if (brands.length) {
      rows.push({ file: f, status: "FAIL", note: `peer rollup ids not anonymized: ${brands.map((b) => b.rollup).join(",")}` }); fail++;
    } else {
      rows.push({ file: f, status: "OK", note: `${n} rollups` }); ok++;
    }
    continue;
  }
  if (f.startsWith("withdraw-") || j.type === "bergwacht-withdrawal-passport") {
    const s = checkWithdrawPassportShape(j);
    if (!s.valid) { rows.push({ file: f, status: "FAIL", note: JSON.stringify(s.checks) }); fail++; }
    else { rows.push({ file: f, status: "OK", note: `withdraw #${j.withdrawalIndex} batch ${j.batchIndex}` }); ok++; }
    continue;
  }
  rows.push({ file: f, status: "SKIP", note: "unclassified" }); skip++;
}

for (const r of rows) {
  const col = r.status === "OK" ? c.g : r.status === "FAIL" ? c.r : c.d;
  console.log(`  ${col(r.status.padEnd(4))}  ${r.file}  ${c.d(r.note)}`);
}
console.log(`\n${c.b("evidence-check")}  ${ok} ok · ${fail} fail · ${skip} skip`);
process.exit(fail ? 1 : 0);
