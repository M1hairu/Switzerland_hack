#!/usr/bin/env node
// CBOM hygiene:
// 1) production contracts/*.sol (not demo/) must not verify classical signatures
// 2) no full 20-byte classical Ethereum precompile addresses in production sources
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONTRACTS = path.join(ROOT, "contracts");
const FORBIDDEN_FN = /\b(ecrecover|ecAdd|ecMul|ecPairing|ripemd160)\b/i;
// Ethereum yellow-paper classical precompiles (20-byte form, any casing / 0x padding).
const CLASSICAL_PRECOMPILES = [
  "0000000000000000000000000000000000000001", // ecrecover
  "0000000000000000000000000000000000000002", // sha256 — allowed? Qore uses sha256 elsewhere but not as precompile addr in contracts typically
  "0000000000000000000000000000000000000003", // ripemd160
  "0000000000000000000000000000000000000004", // identity
  "0000000000000000000000000000000000000005", // modexp
  "0000000000000000000000000000000000000006", // ecAdd
  "0000000000000000000000000000000000000007", // ecMul
  "0000000000000000000000000000000000000008", // ecPairing
  "0000000000000000000000000000000000000009", // blake2f
];
// Only fail on signature / ECC classical ones that break the Q-Day story (1,3,6,7,8).
const FAIL_PRECOMPILES = new Set([
  "0000000000000000000000000000000000000001",
  "0000000000000000000000000000000000000003",
  "0000000000000000000000000000000000000006",
  "0000000000000000000000000000000000000007",
  "0000000000000000000000000000000000000008",
]);

/** Strip line/block comments and string literals so address hits in comments don't false-positive. */
function blankCommentsAndStrings(src) {
  let out = "";
  let i = 0;
  while (i < src.length) {
    if (src[i] === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") { out += " "; i++; }
      continue;
    }
    if (src[i] === "/" && src[i + 1] === "*") {
      out += "  "; i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) { out += src[i] === "\n" ? "\n" : " "; i++; }
      if (i < src.length) { out += "  "; i += 2; }
      continue;
    }
    if (src[i] === '"') {
      out += " "; i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === "\\" && i + 1 < src.length) { out += "  "; i += 2; continue; }
        out += src[i] === "\n" ? "\n" : " "; i++;
      }
      if (i < src.length) { out += " "; i++; }
      continue;
    }
    if (src[i] === "'") {
      out += " "; i++;
      while (i < src.length && src[i] !== "'") {
        if (src[i] === "\\" && i + 1 < src.length) { out += "  "; i += 2; continue; }
        out += src[i] === "\n" ? "\n" : " "; i++;
      }
      if (i < src.length) { out += " "; i++; }
      continue;
    }
    out += src[i++];
  }
  return out;
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "out" || name === "demo") continue;
      walk(p, out);
    } else if (name.endsWith(".sol")) out.push(p);
  }
  return out;
}

const files = walk(CONTRACTS);
let bad = 0;
for (const f of files) {
  const raw = readFileSync(f, "utf8");
  const src = blankCommentsAndStrings(raw);
  const hits = [...src.matchAll(new RegExp(FORBIDDEN_FN.source, "gi"))].map((h) => h[0]);
  const lower = src.toLowerCase().replace(/0x/g, "");
  const pre = [];
  for (const addr of FAIL_PRECOMPILES) {
    if (lower.includes(addr)) pre.push("0x" + addr.slice(-2));
  }
  if (hits.length || pre.length) {
    bad++;
    console.error(`FAIL  ${path.relative(ROOT, f)}: ${[...hits, ...pre.map((p) => `precompile ${p}`)].join(", ")}`);
  } else {
    console.log(`OK    ${path.relative(ROOT, f)}`);
  }
}

const demo = path.join(CONTRACTS, "demo");
let demoOk = 0;
try {
  for (const name of readdirSync(demo).filter((n) => n.endsWith(".sol"))) {
    const src = readFileSync(path.join(demo, name), "utf8");
    if (FORBIDDEN_FN.test(src)) { console.log(`DEMO  contracts/demo/${name} (classical ok here)`); demoOk++; }
  }
} catch { /* no demo */ }

if (!files.length) { console.error("no production .sol files"); process.exit(1); }
console.log(`\ncbom-check: ${files.length - bad}/${files.length} production clean; ${demoOk} demo twin(s); classical precompiles gated`);
process.exit(bad ? 1 : 0);
