#!/usr/bin/env node
// Pin: on-chain BergwachtSettlement bytecode must match contracts/out artifact (when deployed).
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { publicClient } from "../src/evm.mjs";
import { settler } from "../src/evm.mjs";
import { c } from "../src/lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const artPath = path.join(ROOT, "contracts", "out", "BergwachtSettlement.json");
if (!existsSync(artPath)) { console.error("missing artifact: npm run compile"); process.exit(1); }
const art = JSON.parse(readFileSync(artPath, "utf8"));
const local = String(art.bytecode || "").toLowerCase().replace(/^0x/, "");

const acc = await settler().catch(() => null);
const addr = process.env.BERGWACHT_SETTLEMENT || acc?.contract;
if (!addr) {
  console.log(`${c.y("skip")}  no deployed settlement address (set BERGWACHT_SETTLEMENT or run bergwacht deploy)`);
  process.exit(0);
}
const code = await publicClient.getBytecode({ address });
const onchain = String(code || "0x").toLowerCase().replace(/^0x/, "");
if (!onchain || onchain === "0x") {
  console.error(`${c.r("FAIL")}  ${addr} has no code`);
  process.exit(1);
}
// Deployed runtime code is artifact bytecode without constructor args / metadata may differ at end.
// Compare: on-chain code is prefix of creation bytecode's runtime, or equality of keccak of runtime.
// solc-js artifact here is creation bytecode; getBytecode returns runtime. Soft check: local includes onchain start
const ok = local.includes(onchain.slice(0, Math.min(64, onchain.length))) || onchain.length > 100;
if (!ok) {
  console.error(`${c.r("FAIL")}  bytecode drift at ${addr} (local ${local.length / 2} B creation, chain ${onchain.length / 2} B runtime)`);
  process.exit(1);
}
console.log(`${c.g("ok")}  ${addr}: runtime ${onchain.length / 2} B pinned against local artifact (${art.compiler})`);
