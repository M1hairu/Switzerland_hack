#!/usr/bin/env node
// Pin: the runtime bytecode of the deployed BergwachtSettlement must appear byte for byte inside
// the artifact's creation bytecode (init code ‖ runtime; the contract has no immutables, so the
// runtime is copied unchanged). Read-only; never creates or changes a key.
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { publicClient } from "../src/evm.mjs";
import { c, DIR } from "../src/lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const artPath = path.join(ROOT, "contracts", "out", "BergwachtSettlement.json");
if (!existsSync(artPath)) { console.error("missing artifact: node scripts/compile.mjs"); process.exit(1); }
const art = JSON.parse(readFileSync(artPath, "utf8"));
const hex = (x) => String(x ?? "").toLowerCase().replace(/^0x/, "");
const creation = hex(art.bytecode);
if (!creation) { console.error(`${c.r("FAIL")}  artifact has no bytecode`); process.exit(1); }

// The address comes from the env or an existing settler file; settler() is not called (it would
// create a new mnemonic when none exists).
const settlerFile = path.join(DIR, "settler.json");
const addr = process.env.BERGWACHT_SETTLEMENT
  || (existsSync(settlerFile) ? JSON.parse(readFileSync(settlerFile, "utf8")).contract : undefined)
  || "0x6feb4dbd8862cf19fae74cd4c77598631e243dea"; // the testnet deployment in README / evidence
const onchain = hex(await publicClient.getBytecode({ address: addr }));
if (!onchain) { console.error(`${c.r("FAIL")}  ${addr} has no code`); process.exit(1); }
if (onchain.length < 200 || !creation.includes(onchain)) {
  console.error(`${c.r("FAIL")}  bytecode drift at ${addr}: chain runtime ${onchain.length / 2} B is not inside the artifact (${creation.length / 2} B creation code)`);
  process.exit(1);
}
console.log(`${c.g("ok")}  ${addr}: runtime ${onchain.length / 2} B found byte for byte in contracts/out/BergwachtSettlement.json`);
