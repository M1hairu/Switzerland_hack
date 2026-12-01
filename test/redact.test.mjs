import { test } from "node:test";
import assert from "node:assert/strict";
import { redact } from "../src/redact.mjs";

const SEED = "ab".repeat(32); // 64 hex — a 32-byte seed
const TX = "cd".repeat(32); // 64 hex — a tx hash
const OTHER = "12".repeat(32); // another 64-hex hash
const KEM = "ef".repeat(64); // 128 hex — a 64-byte ML-KEM seed
const ADDR = "98".repeat(20); // 40 hex — an address, not a key
const ALMOST = "a".repeat(63);

const PEM = [
  "-----BEGIN PRIVATE KEY-----",
  "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7v+secret",
  "-----END PRIVATE KEY-----",
].join("\n");

test("a 64-hex string labelled seed becomes [redacted]", () => {
  assert.equal(SEED.length, 64);
  assert.equal(redact(`opened with seed ${SEED} for ana`), "opened with seed [redacted] for ana");
  assert.equal(redact(`seed=${SEED.toUpperCase()}`), "seed=[redacted]");
});

test("a 64-hex tx hash stays only when the caller lists it in publicHex", () => {
  assert.equal(TX.length, 64);
  const line = `posted tx ${TX}`;
  assert.equal(redact(line), "posted tx [redacted]");
  assert.equal(redact(line, { publicHex: [] }), "posted tx [redacted]");
  assert.equal(redact(line, { publicHex: [TX] }), line);
  assert.equal(redact(line, { publicHex: [`0x${TX.toUpperCase()}`] }), line);
  assert.equal(redact(`tx ${TX.toUpperCase()}`, { publicHex: [TX] }), `tx ${TX.toUpperCase()}`);
});

test("every listed public hash stays and an unlisted 64-hex run does not", () => {
  const line = `${TX} ${SEED} ${OTHER}`;
  assert.equal(
    redact(line, { publicHex: [TX, `0x${OTHER}`] }),
    `${TX} [redacted] ${OTHER}`,
  );
});

test("hex runs longer than 64 are redacted; a 40-hex address and a short amount stay", () => {
  assert.equal(ADDR.length, 40);
  assert.equal(KEM.length, 128);
  const line = `from 0x${ADDR} kem ${KEM} amount 12.5 qty 1500000`;
  assert.equal(redact(line), `from 0x${ADDR} kem [redacted] amount 12.5 qty 1500000`);
});

test("a 63-hex run is not long enough to be a key", () => {
  assert.equal(ALMOST.length, 63);
  const line = `ref ${ALMOST} qty 42`;
  assert.equal(redact(line), line);
});

test("a PEM BEGIN…KEY block, including its body, becomes [redacted]", () => {
  const line = `key follows\n${PEM}\nthen addr ${ADDR}`;
  const out = redact(line);
  assert.equal(out, `key follows\n[redacted]\nthen addr ${ADDR}`);
  assert.equal(out.includes("MIIEv"), false);
  assert.equal(out.includes("BEGIN"), false);
});

test("RSA and public-key PEM blocks are redacted; a certificate is not a key block", () => {
  const rsa = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA+nothex\n-----END RSA PRIVATE KEY-----";
  assert.equal(redact(`oops ${rsa} done`), "oops [redacted] done");
  const pub = "-----BEGIN PUBLIC KEY-----\nMFwwDQYJKoZIhvcNAQEBBQADSwAwSA==\n-----END PUBLIC KEY-----";
  assert.equal(redact(pub), "[redacted]");
  const cert = "-----BEGIN CERTIFICATE-----\nMIIBnotakey\n-----END CERTIFICATE-----";
  assert.equal(redact(`cert ${cert}`), `cert ${cert}`);
});

test("a closed PEM block does not swallow a following public tx hash", () => {
  const line = `${PEM} tx ${TX}`;
  assert.equal(redact(line, { publicHex: [TX] }), `[redacted] tx ${TX}`);
});

test("prose that mentions BEGIN and KEY is not a PEM block", () => {
  const line = "BEGIN the KEY ceremony at noon";
  assert.equal(redact(line), line);
});

test("an unclosed PEM key header still hides the following key body", () => {
  const line = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7v+secret\nnext ok";
  const out = redact(line);
  assert.equal(out.includes("MIIEv"), false);
  assert.equal(out.includes("BEGIN"), false);
  assert.match(out, /next ok/);
});
