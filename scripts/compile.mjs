// Compile production + demo contracts with solc-js → contracts/out/*.json
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import solc from "solc";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "contracts", "out");
mkdirSync(OUT, { recursive: true });

const jobs = [
  { file: "BergwachtSettlement.sol", names: ["BergwachtSettlement"] },
  { file: "BergwachtExitVault.sol", names: ["BergwachtExitVault", "BergwachtExitAddress"] },
  {
    file: "BergwachtBondedExitVault.sol",
    imports: ["BergwachtExitVault.sol"],
    names: ["BergwachtBondedExitVault", "BergwachtBondedExitAddress"],
  },
  { file: "demo/ClassicalSettlement.sol", names: ["ClassicalSettlement"] },
  { file: "demo/ClassicalExit.sol", names: ["ClassicalExit"] },
];

for (const { file, imports = [], names } of jobs) {
  const sources = Object.fromEntries([file, ...imports].map((name) => [
    name, { content: readFileSync(path.join(ROOT, "contracts", name), "utf8") },
  ]));
  const input = {
    language: "Solidity",
    sources,
    settings: {
      optimizer: { enabled: true, runs: 200 },
      viaIR: true,
      evmVersion: "cancun",
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
    },
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  const errs = (out.errors ?? []).filter((e) => e.severity === "error");
  for (const e of out.errors ?? []) if (e.severity === "error") console.error(e.formattedMessage);
  if (errs.length) process.exit(1);
  for (const name of names) {
    const c = out.contracts[file][name];
    if (!c) { console.error(`missing contract ${name} in ${file}`); process.exit(1); }
    writeFileSync(
      path.join(OUT, `${name}.json`),
      JSON.stringify({ abi: c.abi, bytecode: `0x${c.evm.bytecode.object}`, compiler: solc.version() }, null, 2),
    );
    console.log(`compiled ${name}: ${c.evm.bytecode.object.length / 2} bytes (solc ${solc.version()})`);
  }
}

const need = ["BergwachtSettlement.json", "BergwachtExitVault.json", "BergwachtBondedExitVault.json", "ClassicalSettlement.json", "ClassicalExit.json"];
for (const n of need) if (!readdirSync(OUT).includes(n)) { console.error(`missing ${n}`); process.exit(1); }
