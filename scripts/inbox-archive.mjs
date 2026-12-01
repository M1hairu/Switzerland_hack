#!/usr/bin/env node
// Dump the rollup inbox to evidence/inbox/<rollup>.jsonl (one object per line: seq, poster, txHash, payloadHex).
import { mkdirSync, writeFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rest, rollupId, c, bytesToHex } from "../src/lib.mjs";
import { entriesBetween } from "../src/inbox.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EVIDENCE = path.join(ROOT, "evidence");

let id;
try { id = process.env.BERGWACHT_ROLLUP || rollupId(); }
catch {
  const t = existsSync(EVIDENCE) ? readdirSync(EVIDENCE).find((f) => /^ticket-.*\.json$/.test(f) && !f.includes("tampered")) : null;
  if (t) id = JSON.parse(readFileSync(path.join(EVIDENCE, t), "utf8")).rollupId;
}
if (!id) { console.error("no rollup id"); process.exit(1); }

const inbox = await rest.getInbox(id);
const from = Number(process.env.BERGWACHT_FROM ?? 0);
const to = Number(process.env.BERGWACHT_TO ?? inbox.headSequence);
const entries = await entriesBetween(id, from, to);
const dir = path.join(EVIDENCE, "inbox");
mkdirSync(dir, { recursive: true });
const file = path.join(dir, `${id}.jsonl`);
const lines = entries.map((e) => JSON.stringify({
  sequence: e.seq,
  height: e.height != null ? String(e.height) : null,
  poster: e.poster,
  txHash: e.txHash ?? null,
  size: e.payload.length,
  payloadHex: bytesToHex(e.payload),
}));
writeFileSync(file, lines.join("\n") + (lines.length ? "\n" : ""));
console.log(`${c.g("ok")}  ${id}: ${entries.length} posts (#${from + 1}..#${to}) → ${path.relative(ROOT, file)}`);
