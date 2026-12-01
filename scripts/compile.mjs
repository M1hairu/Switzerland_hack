// Compile contracts/BergwachtSettlement.sol with solc-js; writes contracts/out/BergwachtSettlement.json.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import solc from "solc";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const name = "BergwachtSettlement";
const input = {
  language: "Solidity",
  sources: { [`${name}.sol`]: { content: readFileSync(path.join(ROOT, "contracts", `${name}.sol`), "utf8") } },
  settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true, evmVersion: "cancun", outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } } },
};
const out = JSON.parse(solc.compile(JSON.stringify(input)));
const errs = (out.errors ?? []).filter((e) => e.severity === "error");
for (const e of out.errors ?? []) console.error(e.formattedMessage);
if (errs.length) process.exit(1);
const c = out.contracts[`${name}.sol`][name];
mkdirSync(path.join(ROOT, "contracts", "out"), { recursive: true });
writeFileSync(path.join(ROOT, "contracts", "out", `${name}.json`), JSON.stringify({ abi: c.abi, bytecode: `0x${c.evm.bytecode.object}`, compiler: solc.version() }, null, 2));
console.log(`compiled ${name}: ${c.evm.bytecode.object.length / 2} bytes (solc ${solc.version()})`);
