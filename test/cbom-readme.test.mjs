// README algorithm names must be inventory entries in cbom.json (#70).
// Read both files as text. A miss fails with that name.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");

/** Parameter-set identifiers, not English around them ("ML-DSA-signed", a bare "ML-KEM"). */
export const ALGORITHM_RE = /\b(?:ML-DSA-\d+|ML-KEM-\d+|SLH-DSA-\d+|SHAKE-\d+|SHA3-\d+|SHA-\d+|AES-\d+-GCM|HMAC-SHA-?\d+|HKDF-SHA-?\d+|ChaCha20-Poly1305|X25519|X448|Ed25519|secp256k1|secp256r1|RIPEMD-160|Keccak-256)\b/g;

export function readmeAlgorithmNames(text) {
  return [...new Set(text.match(ALGORITHM_RE) ?? [])];
}

/** Component `name` values from cbom.json. */
export function cbomListedNames(cbomText) {
  const bom = JSON.parse(cbomText);
  const names = new Set();
  for (const c of bom.components ?? []) if (typeof c.name === "string") names.add(c.name);
  return names;
}

export function missingFromCbom(readme, cbomText) {
  const listed = cbomListedNames(cbomText);
  return readmeAlgorithmNames(readme).filter((n) => !listed.has(n));
}

test("the README names ML-DSA-87, ML-DSA-44, ML-KEM-1024, SHA-256 and secp256k1", () => {
  const names = readmeAlgorithmNames(read("README.md"));
  for (const n of ["ML-DSA-87", "ML-DSA-44", "ML-KEM-1024", "SHA-256", "secp256k1"]) {
    assert.ok(names.includes(n), n);
  }
});

test("every algorithm the README names is in cbom.json", () => {
  const missing = missingFromCbom(read("README.md"), read("cbom.json"));
  assert.deepEqual(missing, [], `missing from cbom.json: ${missing.join(", ")}`);
});

test("a primitive the README names and the inventory does not list fails with that name", () => {
  const missing = missingFromCbom("hybrid X25519 and ML-KEM-512, still ML-KEM-1024", read("cbom.json"));
  assert.deepEqual(missing, ["X25519", "ML-KEM-512"]);
});

test("ML-DSA-signed and a bare ML-KEM are not extra primitives", () => {
  const missing = missingFromCbom("ML-DSA-signed batches and an ML-KEM key, using ML-DSA-87", read("cbom.json"));
  assert.deepEqual(missing, []);
});
