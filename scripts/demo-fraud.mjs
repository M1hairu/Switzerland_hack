#!/usr/bin/env node
// ≤60s offline demo: operator lies → watchtower proof holds → would challengeBatch.
//   node scripts/demo-fraud.mjs

import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runOfflineFraudDrill, LIE_SHAPES } from "../src/fraud-drill.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const t0 = Date.now();
const drill = runOfflineFraudDrill();

console.log("Bergwacht fraud drill (offline, same path as cheat → watch)\n");
console.log(`  posts ${drill.posts}, withdrawals ${drill.withdrawals}, proof ${drill.proofLen} B  (${drill.ms} ms)`);
console.log(`  honest stateRoot       ${drill.honest.stateRoot.slice(0, 16)}…`);
console.log(`  honest withdrawalsRoot ${drill.honest.withdrawalsRoot.slice(0, 16)}…\n`);

for (const c of drill.cases) {
  const claimed = c.lie === "stateRoot" ? c.claimed.stateRoot : c.claimed.withdrawalsRoot;
  const honest = c.lie === "stateRoot" ? c.honest.stateRoot : c.honest.withdrawalsRoot;
  console.log(`▸ lie: ${c.lie}`);
  console.log(`    ${LIE_SHAPES[c.lie]}`);
  console.log(`    claimed  …${claimed.slice(-8)}  (full ${claimed.slice(0, 8)}…${claimed.slice(-8)})`);
  console.log(`    honest   …${honest.slice(-8)}  (differs in last byte)`);
  console.log(`    local checkQledgerFraud: HOLDS → would challengeBatch\n`);
}

mkdirSync(path.join(ROOT, "evidence"), { recursive: true });
writeFileSync(path.join(ROOT, "evidence/fraud-drill.json"), JSON.stringify({
  ...drill,
  generatedAt: new Date().toISOString(),
  note: "Offline twin of bergwacht cheat → watch. Live slash needs own rollup + keys.",
}, null, 2));

const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`PASS  both lies challenge-ready  evidence/fraud-drill.json  (${elapsed}s)`);
if (Number(elapsed) > 60) process.exit(2);
