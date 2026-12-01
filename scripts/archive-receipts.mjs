#!/usr/bin/env node
// Archive every final batch's settlement receipt under evidence/receipts/<rollup>/ + index.json.
import { mkdirSync, writeFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSettlementReceipt } from "@qorechain/rdk";
import { rdk, rest, rollupId, c } from "../src/lib.mjs";
import { isFinal } from "../src/watchtower.mjs";
import { verifyReceiptDurable } from "../src/receipt.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EVIDENCE = path.join(ROOT, "evidence");

let id;
try { id = process.env.BERGWACHT_ROLLUP || rollupId(); }
catch {
  const tickets = existsSync(EVIDENCE) ? readdirSync(EVIDENCE).filter((f) => f.startsWith("ticket-") && f.endsWith(".json")) : [];
  if (tickets[0]) id = JSON.parse(readFileSync(path.join(EVIDENCE, tickets[0]), "utf8")).rollupId;
}
if (!id) { console.error("no rollup id"); process.exit(1); }

const dir = path.join(EVIDENCE, "receipts", id);
mkdirSync(dir, { recursive: true });
const batches = (await rest.listBatches(id)).filter((b) => isFinal(b.status)).sort((a, b) => a.batchIndex - b.batchIndex);
const index = [];
let built = 0, verified = 0;
for (const b of batches) {
  const file = path.join(dir, `batch-${b.batchIndex}.json`);
  let receipt;
  if (existsSync(file)) receipt = JSON.parse(readFileSync(file, "utf8"));
  else {
    try {
      receipt = await buildSettlementReceipt(rdk, id, b.batchIndex);
      writeFileSync(file, JSON.stringify(receipt, null, 2));
      built++;
    } catch (e) {
      index.push({ batchIndex: b.batchIndex, error: e.message.slice(0, 120) });
      continue;
    }
  }
  const v = await verifyReceiptDurable(receipt, { client: rdk });
  if (v.valid) verified++;
  index.push({
    batchIndex: b.batchIndex, file: path.relative(ROOT, file), valid: v.valid, pruned: Boolean(v.pruned),
    stateRoot: receipt.stateRoot, submittedAt: b.submittedAt,
  });
}
const idxPath = path.join(dir, "index.json");
writeFileSync(idxPath, JSON.stringify({ rollupId: id, asOf: new Date().toISOString(), batches: index.length, verified, newlyBuilt: built, index }, null, 2));
console.log(`${c.g("ok")}  ${id}: ${verified}/${index.length} receipts valid (${built} newly built) → ${path.relative(ROOT, idxPath)}`);
process.exit(verified === index.length && index.length ? 0 : 1);
