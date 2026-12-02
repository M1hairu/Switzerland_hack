#!/usr/bin/env node
// Runs the OFFLINE fast-exit campaign (#293) and writes evidence/fastexit-pilot-offline.md.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runOfflineCampaign, renderReport } from "../src/fastexit-pilot.mjs";
const r = await runOfflineCampaign({ withdrawals: 120 });
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "evidence", "fastexit-pilot-offline.md");
writeFileSync(out, renderReport(r));
console.log(renderReport(r));
if (!r.reconciliation.ok) process.exit(1);
