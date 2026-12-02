// Guard for cbom.json (CycloneDX 1.6 cryptographic bill of materials).
//
// An allowlist, not a blocklist: every import from a crypto module (@noble/*, @scure/*,
// @cosmjs/crypto, node:crypto, viem/accounts), every crypto global and every Solidity builtin
// must be mapped below to a component of cbom.json with its exact parameter set. Anything
// unmapped fails, so ml_kem512 or ed25519 cannot slip in next to the listed ml_kem1024.
// RDK/SDK calls that run a primitive internally are mapped by name (NAME_DETECTORS).
// Comments are stripped first, so a word in a comment never counts.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");

/** Source files that make up the product, relative to ROOT. */
export function sourceFiles(root = ROOT) {
  const out = ["bin/bergwacht.mjs"];
  for (const f of readdirSync(path.join(root, "src"))) if (f.endsWith(".mjs")) out.push(`src/${f}`);
  for (const f of readdirSync(path.join(root, "contracts"))) if (f.endsWith(".sol")) out.push(`contracts/${f}`);
  return out;
}

/** Remove comments, keep strings. Throws when it ends inside a string or comment (so a tokenizer slip is loud). */
export function stripComments(text, sol = false) {
  let out = "";
  const n = text.length;
  const RE_PREV = /[(,=:[!&|?{};+\-*%<>~^]$|\breturn$/;
  const str = (i, q) => { // copy a quoted string starting at i, return next index
    let j = i + 1;
    while (j < n && text[j] !== q) { if (text[j] === "\\") j++; if (text[j] === "\n" && q !== "`") throw new Error(`unterminated string near ${text.slice(i, i + 30)}`); j++; }
    if (j >= n) throw new Error("unterminated string at end of file");
    out += text.slice(i, j + 1);
    return j + 1;
  };
  let i = 0;
  while (i < n) {
    const c = text[i], d = text[i + 1];
    if (c === "/" && d === "/") { while (i < n && text[i] !== "\n") i++; continue; }
    if (c === "/" && d === "*") { const e = text.indexOf("*/", i + 2); if (e < 0) throw new Error("unterminated block comment"); out += " "; i = e + 2; continue; }
    if (c === '"' || c === "'") { i = str(i, c); continue; }
    if (c === "`" && !sol) { i = str(i, c); continue; } // template text kept as is (no nested-backtick support needed here)
    if (c === "/" && !sol && RE_PREV.test(out.trimEnd())) { // regex literal
      let j = i + 1, cls = false;
      while (j < n && (text[j] !== "/" || cls)) { if (text[j] === "\\") j++; else if (text[j] === "[") cls = true; else if (text[j] === "]") cls = false; if (text[j] === "\n") throw new Error("unterminated regex"); j++; }
      out += text.slice(i, j + 1); i = j + 1; continue;
    }
    out += c; i++;
  }
  return out;
}

/** Crypto modules whose every import must be mapped. */
const CRYPTO_MODULE = /^(?:@noble\/|@scure\/|@qorechain\/pqc|@cosmjs\/crypto$|node:crypto$|crypto$|viem\/accounts$)/;

/** module#exact-name -> bom-ref. Exact parameter sets: ml_kem1024, not ml_kem*. */
export const IMPORT_MAP = {
  "@noble/post-quantum/ml-kem#ml_kem1024": "alg-ml-kem-1024",
  "@noble/post-quantum/ml-dsa#ml_dsa44": "alg-ml-dsa-44",
  "@noble/post-quantum/ml-dsa#ml_dsa87": "alg-ml-dsa-87",
  "@noble/ciphers/aes#gcm": "alg-aes-256-gcm",
  "@noble/hashes/hkdf#hkdf": "alg-hkdf-sha256",
  "@noble/hashes/sha2#sha256": "alg-sha-256",
  "@noble/hashes/sha3#shake256": "alg-shake-256",
  "@noble/hashes/sha3#keccak_256": "alg-keccak-256",
  "@noble/hashes/ripemd160#ripemd160": "alg-ripemd-160",
  "node:crypto#createHash": "alg-sha-256", // only with "sha256", checked below
  "@cosmjs/crypto#Bip39": "alg-pbkdf2-hmac-sha512",
  "@cosmjs/crypto#Random": "alg-csprng",
  "viem/accounts#privateKeyToAccount": "alg-secp256k1",
};

/** RDK/SDK/Solidity names that run a primitive for us -> bom-ref. JS and Solidity are matched apart. */
export const NAME_DETECTORS = {
  "alg-ml-kem-1024": /\bsealEnvelope\b|\bopenEnvelope\b|\bkemKeyFingerprint\b|\bkemKeypairFromSeed\b|\bregisterKemKey\b/,
  "alg-ml-dsa-87": /\bpqcSign\b|\bpqcVerify\b|\bpqcKeypairFromEnv\b|\bsignProofOfPossession\b|\bconnectTx\b|\bEthNativeSigner\b|\bensurePqcRegistered\b|\bgeneratePqcKeypair\b/,
  "alg-ml-dsa-44": /\bsignQledgerTx\b|\bqledgerKeypairFromSeed\b/,
  "alg-aes-256-gcm": /\bsealEnvelope\b|\bopenEnvelope\b/,
  "alg-hkdf-sha256": /\bsealEnvelope\b|\bopenEnvelope\b/,
  "alg-sha-256": /(?<![.\w])sha256\s*\(|\bsealEnvelope\b|\bopenEnvelope\b|\bkemKeyFingerprint\b|\bqledgerAccumulate\b|\bpostedDataHash\b|\bexecuteQledger\b|\bbuildQledgerFraudProof\b|\bqledgerAccountId\b|\bqledgerWithdrawalProof\b/,
  "alg-shake-256": /\bqledgerWithdrawalsRoot\b|\bqledgerWithdrawalProof\b|\bwithdrawalsRootMatches\b|\bbuildQledgerFraudProof\b|\bpqcKeypairFromEnv\b|\bderiveUnifiedAccount\b/,
  "alg-keccak-256": /\bprivateKeyToAccount\b|\bderiveUnifiedAccount\b/,
  "alg-ripemd-160": /\bsignerFromEnv\b|\bderiveUnifiedAccount\b|\bderiveNativeAccount\b/,
  "alg-secp256k1": /\bsecp256k1\b|\bsignerFromEnv\b|\bprivateKeyToAccount\b|\bderiveUnifiedAccount\b|\bEthNativeSigner\b/,
  "alg-hmac-sha512": /\bsignerFromEnv\b|\bderiveUnifiedAccount\b|\bderiveNativeAccount\b/,
  "alg-pbkdf2-hmac-sha512": /\bsignerFromEnv\b|\bderiveUnifiedAccount\b|\bderiveNativeAccount\b/,
  "alg-csprng": /\bgetRandomValues\b|\bgenerateMnemonic\b|\bsealEnvelope\b|\bgeneratePqcKeypair\b/,
};
export const SOL_DETECTORS = {
  "alg-ml-dsa-87": /\bPQC_VERIFY\b|\bPQC_KEYS\b/,
  "alg-sha-256": /(?<![.\w])sha256\s*\(/,
  "alg-keccak-256": /(?<![.\w])keccak256\s*\(/,
  "alg-ripemd-160": /(?<![.\w])ripemd160\s*\(/,
  "alg-secp256k1": /(?<![.\w])ecrecover\s*\(/,
};
/** The two precompile addresses the contract may call; any other 40-hex address literal is unmapped. */
const SOL_PRECOMPILES = { "0x0000000000000000000000000000000000000a01": "alg-ml-dsa-87", "0x0000000000000000000000000000000000000a02": "alg-ml-dsa-87" };
const SOL_UNMAPPED = /(?<![.\w])(?:sha3|blake2f?|ecadd|ecmul|ecpairing|modexp)\s*\(/i;
/** Primitives with no mapping at all: any use fails (getRandomValues is mapped above). */
const JS_UNMAPPED = /\bsubtle\b|\bwebcrypto\b|\brandomBytes\b|\brandomFillSync\b|\bcreateHmac\b|\bcreate(?:Cipheriv|Decipheriv|Sign|Verify|ECDH|DiffieHellman)\b|\bpbkdf2(?:Sync)?\b|\bscrypt(?:Sync)?\b|\bhkdfSync\b|\bgenerateKeyPair(?:Sync)?\b|\bgenerateKey(?:Sync)?\b/;
/** Reviewed dependencies: a new one must be classified here (and in cbom.json if it does crypto) before it lands. */
export const REVIEWED_DEPS = {
  "@cosmjs/crypto": "BIP39 mnemonic and Random.getBytes (alg-pbkdf2-hmac-sha512, alg-csprng)",
  "@cosmjs/stargate": "transport and signing client, no primitive of its own",
  "@noble/ciphers": "AES-GCM (alg-aes-256-gcm)",
  "@noble/hashes": "SHA-2, SHA-3, HKDF (alg-sha-256, alg-shake-256, alg-hkdf-sha256)",
  "@noble/post-quantum": "ML-KEM-1024, ML-DSA-44 (alg-ml-kem-1024, alg-ml-dsa-44)",
  "@qorechain/rdk": "rollup SDK: envelope, qledger roots, hybrid signing",
  "@qorechain/sdk": "HD derivation, ML-DSA-87, hybrid signing",
  "viem": "EVM client; privateKeyToAccount (alg-secp256k1, alg-keccak-256)",
  "solc": "dev only: compiles the contract",
  "esbuild": "dev only: bundles src/verify-core.mjs into web/verify/verify.js, no primitive of its own",
};
export const unreviewedDeps = (pkg) => [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})].filter((d) => !(d in REVIEWED_DEPS));

/** Classical key exchange or asymmetric encryption: never acceptable for confidentiality here. */
export const FORBIDDEN = [/x25519|x448/i, /\becdh\b|createECDH|getSharedSecret/i, /createDiffieHellman|diffieHellman/i, /\bpublicEncrypt\b|\bprivateDecrypt\b|RSA-OAEP|\brsa\b/i];

/** Named imports of crypto modules: [{mod, name}]. `import x`, `import * as x` and require() count as name "*". */
export function cryptoImports(code) {
  const found = [];
  const norm = (m) => m.replace(/\.js$/, "");
  const add = (mod, name) => { if (CRYPTO_MODULE.test(mod)) found.push({ mod: norm(mod), name }); };
  for (const m of code.matchAll(/\bimport\s+([^;"']*?)\s*from\s*["']([^"']+)["']/g)) {
    const clause = m[1].trim();
    const braces = /\{([^}]*)\}/.exec(clause);
    if (braces) for (const part of braces[1].split(",")) { const nm = part.trim().split(/\s+as\s+/)[0]; if (nm) add(m[2], nm); }
    const rest = clause.replace(/\{[^}]*\}/, "").replace(/,/g, " ").trim();
    if (rest) add(m[2], "*");
  }
  for (const m of code.matchAll(/\bimport\s*["']([^"']+)["']/g)) add(m[1], "*");
  for (const m of code.matchAll(/\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g)) add(m[1], "*");
  return found;
}

/** What `file` uses: Map(bom-ref -> why) and the problems that no mapping can explain. */
export function scan(file, text) {
  const uses = new Map(), problems = [];
  const use = (ref, why) => { if (!uses.has(ref)) uses.set(ref, why); };
  const sol = file.endsWith(".sol");
  const code = stripComments(text, sol);
  if (sol) {
    for (const [ref, re] of Object.entries(SOL_DETECTORS)) if (re.test(code)) use(ref, "solidity builtin or precompile");
    for (const a of code.match(/0x[0-9a-fA-F]{40}\b/g) ?? []) {
      const ref = SOL_PRECOMPILES[a.toLowerCase()];
      if (ref) use(ref, "precompile"); else problems.push(`${file}: address literal ${a} is not a mapped precompile`);
    }
    const u = SOL_UNMAPPED.exec(code);
    if (u) problems.push(`${file}: Solidity builtin ${u[0]} is not mapped`);
    for (const m of code.matchAll(/\baddress\s*\(\s*(0x[0-9a-fA-F]+|\d+)\s*\)/g)) {
      const v = Number(m[1]);
      if (v >= 1 && v < 0x100) problems.push(`${file}: ${m[0]} calls a precompile (0x01-0xff) that is not mapped`);
    }
  } else {
    for (const { mod, name } of cryptoImports(code)) {
      const ref = IMPORT_MAP[`${mod}#${name}`];
      if (ref) use(ref, `import ${name} from ${mod}`); else problems.push(`${file}: import ${name} from ${mod} is not mapped to a cbom.json component`);
    }
    for (const m of code.matchAll(/createHash\(\s*([^)]*)\)/g)) if (!/^["']sha256["']$/.test(m[1].trim())) problems.push(`${file}: createHash(${m[1].trim()}) is not SHA-256`);
    const u = JS_UNMAPPED.exec(code);
    if (u) problems.push(`${file}: ${u[0]} is not mapped to a cbom.json component`);
    for (const [ref, re] of Object.entries(NAME_DETECTORS)) { const m = re.exec(code); if (m) use(ref, m[0]); }
  }
  for (const re of FORBIDDEN) if (re.test(code)) problems.push(`${file}: matches forbidden classical primitive ${re}`);
  return { uses, problems };
}

/** Problems of `cbom` against `files` (read through `get`). Exported for the mutation checks below. */
export function audit(cbom, files, get) {
  const problems = [];
  const byRef = new Map(cbom.components.map((c) => [c["bom-ref"], c]));
  const seen = new Map(); // ref -> Set(file)
  for (const f of files) {
    const { uses, problems: p } = scan(f, get(f));
    problems.push(...p);
    for (const [ref, why] of uses) {
      (seen.get(ref) ?? seen.set(ref, new Set()).get(ref)).add(f);
      const comp = byRef.get(ref);
      if (!comp) problems.push(`${f} uses ${ref} (${why}), which is not in cbom.json`);
      else if (!(comp.evidence?.occurrences ?? []).some((o) => o.location === f)) problems.push(`${f} uses ${ref} (${why}), but its occurrences do not list this file`);
    }
  }
  for (const c of cbom.components) for (const o of c.evidence?.occurrences ?? []) {
    if (!seen.get(c["bom-ref"])?.has(o.location)) problems.push(`${c["bom-ref"]} lists ${o.location}, which no longer uses it`);
  }
  return problems;
}

const cbom = () => JSON.parse(read("cbom.json"));
const level = (ref) => cbom().components.find((c) => c["bom-ref"] === ref)?.cryptoProperties.algorithmProperties.nistQuantumSecurityLevel;

test("cbom.json is a CycloneDX 1.6 BOM with crypto-asset components", () => {
  const b = cbom();
  assert.equal(b.bomFormat, "CycloneDX");
  assert.equal(b.specVersion, "1.6");
  assert.match(b.serialNumber, /^urn:uuid:[0-9a-f-]{36}$/);
  assert.equal(b.version, 1);
  assert.ok(b.metadata?.timestamp && b.metadata?.component?.name === "bergwacht");
  const refs = new Set();
  for (const c of b.components) {
    assert.equal(c.type, "cryptographic-asset", c.name);
    assert.ok(c["bom-ref"] && !refs.has(c["bom-ref"]), `unique bom-ref ${c["bom-ref"]}`);
    refs.add(c["bom-ref"]);
    assert.equal(c.cryptoProperties?.assetType, "algorithm", c.name);
    const a = c.cryptoProperties.algorithmProperties;
    assert.ok(a.primitive, `${c.name} primitive`);
    assert.ok(a.parameterSetIdentifier, `${c.name} parameterSetIdentifier`);
    if (a.primitive !== "drbg") assert.ok(Number.isInteger(a.nistQuantumSecurityLevel) && a.nistQuantumSecurityLevel >= 0 && a.nistQuantumSecurityLevel <= 6, `${c.name} level`);
    assert.ok(Array.isArray(a.cryptoFunctions) && a.cryptoFunctions.length > 0, `${c.name} cryptoFunctions`);
    assert.ok(c.evidence?.occurrences?.length > 0, `${c.name} says where it is used`);
    for (const o of c.evidence.occurrences) {
      assert.ok(o.location && o.additionalContext, `${c.name} occurrence has location and role`);
      assert.doesNotThrow(() => read(o.location), `${o.location} exists`);
    }
  }
  // every component the mappings can produce exists
  const wanted = new Set([...Object.values(IMPORT_MAP), ...Object.keys(NAME_DETECTORS), ...Object.keys(SOL_DETECTORS)]);
  for (const r of wanted) assert.ok(refs.has(r), `${r} is mapped but missing from cbom.json`);
});

test("NIST levels: PQ primitives by their category, symmetric by AES key search, 32-byte hashes by SHA-256 collision", () => {
  const exp = { "alg-ml-dsa-87": 5, "alg-ml-dsa-44": 2, "alg-ml-kem-1024": 5, "alg-aes-256-gcm": 5, "alg-sha-256": 2, "alg-shake-256": 2, "alg-keccak-256": 2, "alg-hkdf-sha256": 5, "alg-hmac-sha512": 5, "alg-pbkdf2-hmac-sha512": 5, "alg-secp256k1": 0 };
  for (const [ref, l] of Object.entries(exp)) assert.equal(level(ref), l, ref);
  const by = Object.fromEntries(cbom().components.map((c) => [c["bom-ref"], c.cryptoProperties.algorithmProperties]));
  assert.equal(by["alg-ml-kem-1024"].primitive, "kem");
  assert.equal(by["alg-aes-256-gcm"].primitive, "ae");
  assert.equal(by["alg-hkdf-sha256"].primitive, "kdf");
  assert.equal(by["alg-csprng"].primitive, "drbg");
});

test("every package.json dependency is on the reviewed list", () => {
  assert.deepEqual(unreviewedDeps(JSON.parse(read("package.json"))), []);
  assert.deepEqual(unreviewedDeps({ dependencies: { tweetnacl: "1.0.3", viem: "2" } }), ["tweetnacl"]);
});

test("secp256k1 is honestly classical (level 0) and explains why it is acceptable", () => {
  const c = cbom().components.find((x) => x["bom-ref"] === "alg-secp256k1");
  assert.equal(c.cryptoProperties.algorithmProperties.nistQuantumSecurityLevel, 0);
  const why = c.properties.find((p) => p.name === "bergwacht:why-acceptable")?.value ?? "";
  assert.match(why, /ML-DSA-87/);
  assert.match(why, /hybrid/i);
  assert.match(why, /scoped/i);
  assert.ok(!c.cryptoProperties.algorithmProperties.cryptoFunctions.some((f) => /encrypt|encapsulate/.test(f)), "never used for confidentiality");
});

test("the source uses no primitive that cbom.json does not list, and no classical key exchange", () => {
  const files = sourceFiles();
  assert.ok(files.length >= 10);
  assert.deepEqual(audit(cbom(), files, read), []);
});

test("comments are ignored: the secp256k1 mention in a sealed.mjs comment is not a use", () => {
  assert.ok(!scan("src/sealed.mjs", read("src/sealed.mjs")).uses.has("alg-secp256k1"));
  assert.deepEqual(scan("src/x.mjs", "// x25519 and createECDH\n/* ecdh rsa */ const a = 1;").problems, []);
  assert.equal(stripComments('const u = "https://a//b"; // tail\n'), 'const u = "https://a//b"; \n');
});

test("the guard bites: ml_kem512, ed25519, x25519, createHash(md5), a dropped entry or a stale occurrence", () => {
  const b = cbom();
  const files = sourceFiles();
  const patch = (file, add) => (f) => (f === file ? `${add}\n${read(f)}` : read(f));
  const probs = (get, c = b) => audit(c, files, get);
  assert.ok(probs(patch("src/disclose.mjs", 'import { ml_kem512 } from "@noble/post-quantum/ml-kem.js";')).some((p) => /ml_kem512/.test(p)));
  assert.ok(probs(patch("src/lib.mjs", 'import { ed25519 } from "@noble/curves/ed25519.js";')).some((p) => /ed25519/.test(p)));
  assert.ok(probs(patch("src/lib.mjs", 'import { x25519 } from "@noble/curves/ed25519.js";')).some((p) => /x25519/.test(p)));
  assert.ok(probs(patch("src/sealed.mjs", 'import * as c from "node:crypto";')).some((p) => /import \* from node:crypto|import \*/.test(p)));
  assert.ok(probs(patch("src/sealed.mjs", 'createHash("md5");')).some((p) => /md5/.test(p)));
  assert.ok(probs(patch("contracts/BergwachtSettlement.sol", "bytes32 z = ripemd160(abi.encodePacked(1));")).some((p) => /ripemd/.test(p)));
  assert.ok(probs(patch("src/lib.mjs", "const k = crypto.subtle; const j = subtle.digest;")).some((p) => /subtle/.test(p)));
  assert.ok(probs(patch("src/lib.mjs", 'import { x } from "@qorechain/pqc";')).some((p) => /@qorechain\/pqc/.test(p)));
  assert.ok(probs(patch("contracts/BergwachtSettlement.sol", "address a = address(0x02);")).some((p) => /precompile/.test(p)));
  assert.ok(probs(patch("contracts/BergwachtSettlement.sol", "address z = address(0);")).every((p) => !/precompile/.test(p)));
  const without = (ref) => ({ ...b, components: b.components.filter((c) => c["bom-ref"] !== ref) });
  for (const ref of ["alg-shake-256", "alg-csprng", "alg-ripemd-160"]) assert.ok(probs(read, without(ref)).some((p) => p.includes(ref)), ref);
  const stale = structuredClone(b);
  stale.components[0].evidence.occurrences.push({ location: "src/inbox.mjs", additionalContext: "x" });
  assert.ok(probs(read, stale).some((p) => /no longer uses/.test(p)));
});
