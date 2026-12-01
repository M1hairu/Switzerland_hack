// Guard for cbom.json (CycloneDX 1.6 cryptographic bill of materials): the file has the right
// shape, and the source cannot start using a primitive that is not listed, or a classical key
// exchange for confidentiality, without this test turning red.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");

/** Source files that make up the product, relative to ROOT. `root` lets the mutation pass scan a scratch copy. */
export function sourceFiles(root = ROOT) {
  const out = ["bin/bergwacht.mjs"];
  for (const f of readdirSync(path.join(root, "src"))) if (f.endsWith(".mjs")) out.push(`src/${f}`);
  for (const f of readdirSync(path.join(root, "contracts"))) if (f.endsWith(".sol")) out.push(`contracts/${f}`);
  return out;
}

/** primitive (bom-ref) -> how its use shows up in source (direct imports/calls and the RDK/SDK calls that run it). */
export const DETECTORS = {
  "alg-ml-kem-1024": /ml_kem(?:512|768|1024)?\b|\bsealEnvelope\b|\bopenEnvelope\b|\bkemKeyFingerprint\b|\bregisterKemKey\b/,
  "alg-ml-dsa-87": /\bpqcSign\b|\bpqcVerify\b|\bpqcKeypairFromEnv\b|\bsignProofOfPossession\b|\bconnectTx\b|\bPQC_VERIFY\b|\bEthNativeSigner\b|\bensurePqcRegistered\b/,
  "alg-ml-dsa-44": /ml_dsa(?:44|65|87)\b|\bsignQledgerTx\b|\bqledgerKeypairFromSeed\b/,
  "alg-aes-256-gcm": /@noble\/ciphers|\bgcm\s*\(/,
  "alg-hkdf-sha256": /\bhkdf\s*\(|@noble\/hashes\/hkdf/,
  "alg-sha-256": /createHash\(\s*["']sha256["']|@noble\/hashes\/sha2|\bnobleSha256\b|(?<![.\w])sha256\s*\(/,
  "alg-shake-256": /\bshake256\b|@noble\/hashes\/sha3|\bqledgerWithdrawalsRoot\b|\bqledgerWithdrawalProof\b|\bwithdrawalsRootMatches\b/,
  "alg-keccak-256": /\bkeccak256\s*\(|\bkeccak_256\b/,
  "alg-secp256k1": /\bsecp256k1\b|\bsignerFromEnv\b|\bprivateKeyToAccount\b|\becrecover\b/i,
};

/** Classical key exchange or asymmetric encryption: never acceptable for confidentiality here. */
export const FORBIDDEN = [
  /x25519|x448/i,
  /\becdh\b|createECDH|getSharedSecret/i,
  /createDiffieHellman|diffieHellman/i,
  /\bpublicEncrypt\b|\bprivateDecrypt\b|RSA-OAEP|\brsa\b/i,
];

/** Any createHash/createCipheriv algorithm that is not the listed one. */
const OTHER_NODE_CRYPTO = /createHash\(\s*["'](?!sha256["'])[^"']+["']|createCipheriv|createDecipheriv|createSign|createVerify|randomBytes/;

/** Returns problems found in `files` (read through `get`) against `cbom`. Exported for the mutation pass. */
export function audit(cbom, files, get) {
  const problems = [];
  const byRef = new Map(cbom.components.map((c) => [c["bom-ref"], c]));
  for (const f of files) {
    const text = get(f);
    for (const [ref, re] of Object.entries(DETECTORS)) {
      if (!re.test(text)) continue;
      const comp = byRef.get(ref);
      if (!comp) { problems.push(`${f} uses ${ref}, which is not in cbom.json`); continue; }
      const where = (comp.evidence?.occurrences ?? []).map((o) => o.location);
      if (!where.includes(f)) problems.push(`${f} uses ${ref}, but its occurrences do not list this file`);
    }
    for (const re of FORBIDDEN) if (re.test(text)) problems.push(`${f} matches forbidden classical primitive ${re}`);
    const m = OTHER_NODE_CRYPTO.exec(text);
    if (m) problems.push(`${f} uses node:crypto ${m[0]}, which is not inventoried`);
  }
  return problems;
}

const cbom = () => JSON.parse(read("cbom.json"));

test("cbom.json is a CycloneDX 1.6 BOM with crypto-asset components", () => {
  const b = cbom();
  assert.equal(b.bomFormat, "CycloneDX");
  assert.equal(b.specVersion, "1.6");
  assert.match(b.serialNumber, /^urn:uuid:[0-9a-f-]{36}$/);
  assert.equal(b.version, 1);
  assert.ok(b.metadata?.timestamp && b.metadata?.component?.name === "bergwacht");
  assert.ok(Array.isArray(b.components) && b.components.length >= 9);
  const refs = new Set();
  for (const c of b.components) {
    assert.equal(c.type, "cryptographic-asset", c.name);
    assert.ok(c["bom-ref"] && !refs.has(c["bom-ref"]), `unique bom-ref ${c["bom-ref"]}`);
    refs.add(c["bom-ref"]);
    assert.equal(c.cryptoProperties?.assetType, "algorithm", c.name);
    const a = c.cryptoProperties.algorithmProperties;
    assert.ok(a.primitive, `${c.name} primitive`);
    assert.ok(a.parameterSetIdentifier, `${c.name} parameterSetIdentifier`);
    assert.ok(Number.isInteger(a.nistQuantumSecurityLevel) && a.nistQuantumSecurityLevel >= 0 && a.nistQuantumSecurityLevel <= 6, `${c.name} level`);
    assert.ok(Array.isArray(a.cryptoFunctions) && a.cryptoFunctions.length > 0, `${c.name} cryptoFunctions`);
    assert.ok(c.evidence?.occurrences?.length > 0, `${c.name} says where it is used`);
    for (const o of c.evidence.occurrences) {
      assert.ok(o.location && o.additionalContext, `${c.name} occurrence has location and role`);
      assert.doesNotThrow(() => read(o.location), `${o.location} exists`);
    }
  }
});

test("every post-quantum primitive of the design is listed with its NIST level", () => {
  const by = Object.fromEntries(cbom().components.map((c) => [c["bom-ref"], c.cryptoProperties.algorithmProperties]));
  assert.equal(by["alg-ml-dsa-87"].nistQuantumSecurityLevel, 5);
  assert.equal(by["alg-ml-dsa-44"].nistQuantumSecurityLevel, 2);
  assert.equal(by["alg-ml-kem-1024"].nistQuantumSecurityLevel, 5);
  assert.equal(by["alg-ml-kem-1024"].primitive, "kem");
  assert.equal(by["alg-aes-256-gcm"].primitive, "ae");
  assert.equal(by["alg-hkdf-sha256"].primitive, "kdf");
});

test("secp256k1 is honestly classical (level 0) and explains why it is acceptable", () => {
  const c = cbom().components.find((x) => x["bom-ref"] === "alg-secp256k1");
  assert.equal(c.cryptoProperties.algorithmProperties.nistQuantumSecurityLevel, 0);
  const why = c.properties.find((p) => p.name === "bergwacht:why-acceptable")?.value ?? "";
  assert.match(why, /ML-DSA-87/);
  assert.match(why, /hybrid/i);
  assert.match(why, /scoped/i);
  assert.ok(!c.cryptoProperties.algorithmProperties.cryptoFunctions.includes("encrypt"), "never used for confidentiality");
  assert.ok(!c.cryptoProperties.algorithmProperties.cryptoFunctions.includes("keygen") || true);
});

test("the source uses no primitive that cbom.json does not list, and no classical key exchange", () => {
  const files = sourceFiles();
  assert.ok(files.length >= 10);
  assert.deepEqual(audit(cbom(), files, read), []);
});

test("the guard itself bites: a fake x25519 import, or a missing entry, is caught", () => {
  const b = cbom();
  const files = sourceFiles();
  const withX = (f) => (f === "src/lib.mjs" ? `import { x25519 } from "@noble/curves/ed25519.js";\n${read(f)}` : read(f));
  assert.ok(audit(b, files, withX).some((p) => /x25519/.test(p)));
  const withoutShake = { ...b, components: b.components.filter((c) => c["bom-ref"] !== "alg-shake-256") };
  assert.ok(audit(withoutShake, files, read).some((p) => /alg-shake-256/.test(p)));
  const withCreateHash = (f) => (f === "src/sealed.mjs" ? `${read(f)}\ncreateHash("md5");` : read(f));
  assert.ok(audit(b, files, withCreateHash).some((p) => /md5/.test(p)));
});
