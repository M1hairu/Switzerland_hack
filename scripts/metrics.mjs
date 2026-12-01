#!/usr/bin/env node
// Snapshot chain + local evidence into docs/metrics.json for the README strip.
import { writeFileSync, existsSync, readdirSync, readFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rest, rollupId, CHAIN, c } from "../src/lib.mjs";
import { isFinal, isRejected } from "../src/watchtower.mjs";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EVIDENCE = path.join(ROOT, "evidence");

let id;
try { id = process.env.BERGWACHT_ROLLUP || rollupId(); } catch { id = ""; }
if (!id && existsSync(EVIDENCE)) {
  const t = readdirSync(EVIDENCE).find((f) => /^ticket-.*\.json$/.test(f) && !f.includes("tampered"));
  if (t) id = JSON.parse(readFileSync(path.join(EVIDENCE, t), "utf8")).rollupId;
}
if (!id) { console.error("no rollup"); process.exit(1); }

const batches = await rest.listBatches(id);
const finals = batches.filter((b) => isFinal(b.status));
const rejected = batches.filter((b) => isRejected(b.status));
const fastexits = existsSync(EVIDENCE)
  ? readdirSync(EVIDENCE).filter((f) => f.startsWith("fastexit-") && f.endsWith(".json")).map((f) => {
    const j = JSON.parse(readFileSync(path.join(EVIDENCE, f), "utf8"));
    return { file: f, paid: j.receipt?.paid, amount: j.receipt?.amount, seq: j.receipt?.inboxSeq };
  })
  : [];
const tickets = existsSync(EVIDENCE)
  ? readdirSync(EVIDENCE).filter((f) => /^ticket-.*\.json$/.test(f) && !f.includes("tampered")).length
  : 0;
const coverage = existsSync(EVIDENCE)
  ? readdirSync(EVIDENCE).filter((f) => f.startsWith("coverage-")).length
  : 0;
const board = existsSync(path.join(EVIDENCE, "network-board.json"))
  ? JSON.parse(readFileSync(path.join(EVIDENCE, "network-board.json"), "utf8"))
  : null;

const metrics = {
  asOf: new Date().toISOString(),
  chain: CHAIN,
  rollupId: id,
  batches: { total: batches.length, final: finals.length, rejected: rejected.length, pending: batches.length - finals.length - rejected.length },
  fastexits: { count: fastexits.length, rows: fastexits },
  disclosureTickets: tickets,
  coverageReceipts: coverage,
  networkBoard: board ? { rollups: board.rollups?.length ?? board.results?.length ?? null } : null,
};

mkdirSync(path.join(ROOT, "docs"), { recursive: true });
const out = path.join(ROOT, "docs", "metrics.json");
writeFileSync(out, JSON.stringify(metrics, null, 2));
console.log(`${c.g("ok")}  ${path.relative(ROOT, out)}: ${finals.length} final batches, ${fastexits.length} fastexits, ${tickets} tickets`);
