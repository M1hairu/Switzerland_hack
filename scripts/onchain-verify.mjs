#!/usr/bin/env node
// Re-fetch every explorer hash listed in evidence/ONCHAIN.md from public REST.
// No keys. Exit 1 if fewer than half of claimed txs resolve.
//
//   node scripts/onchain-verify.mjs

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rdk, c } from "../src/lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const md = path.join(ROOT, "evidence/ONCHAIN.md");
if (!existsSync(md)) { console.error("no evidence/ONCHAIN.md"); process.exit(1); }

const text = readFileSync(md, "utf8");
const hashes = [...text.matchAll(/\b([0-9A-Fa-f]{64})\b/g)].map((m) => m[1].toUpperCase());
const uniq = [...new Set(hashes)];
const rest = rdk.network.endpoints.rest.replace(/\/$/, "");

let ok = 0, fail = 0, skip = 0;
for (const h of uniq) {
  // skip short truncated table cells that somehow matched — require full 64
  if (h.length !== 64) { skip++; continue; }
  try {
    const r = await fetch(`${rest}/cosmos/tx/v1beta1/txs/${h}`);
    if (r.status === 404) {
      // may be EVM-only hash
      const evm = await fetch(rdk.network.endpoints.evmRpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionByHash", params: [`0x${h.toLowerCase()}`] }),
      }).then((x) => x.json());
      if (evm.result) { console.log(`${c.g("OK  ")} EVM  ${h.slice(0, 12)}…`); ok++; }
      else { console.log(`${c.r("FAIL")} miss ${h.slice(0, 12)}…`); fail++; }
    } else if (!r.ok) {
      console.log(`${c.r("FAIL")} HTTP ${r.status} ${h.slice(0, 12)}…`); fail++;
    } else {
      const j = await r.json();
      const code = j.tx_response?.code ?? j.txResponse?.code;
      console.log(`${code === 0 || code == null ? c.g("OK  ") : c.y("WARN")} cosmos ${h.slice(0, 12)}… code=${code ?? "?"}`);
      if (code === 0 || code == null) ok++; else fail++;
    }
  } catch (e) {
    console.log(`${c.r("FAIL")} ${h.slice(0, 12)}… ${e.message.slice(0, 60)}`);
    fail++;
  }
}

const total = ok + fail;
console.log(`\nonchain-verify  ${ok}/${total} resolved` + (skip ? ` · ${skip} skipped` : ""));
if (total === 0) process.exit(1);
if (ok / total < 0.5) { console.error("fewer than 50% of ONCHAIN hashes resolved"); process.exit(1); }
process.exit(fail && ok === 0 ? 1 : 0);
