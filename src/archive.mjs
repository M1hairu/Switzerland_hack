// Auditor archive of an opened sealed instruction, so a pruned inbox does not destroy it.
//
// The archive holds a content key — the auditor already opened the ciphertext — and the
// plaintext body, plus sha256(ciphertext). open() checks that hash and that the body JSON
// canonicalizes to the stored body hash. It does not decrypt.
//
// Both hashes sit in the same file as the data they hash, so whoever edits the file can
// recompute them: open() catches accidental corruption, not tampering. Against tampering,
// compare ciphertextHash with the post hash on chain, or decrypt with the stored content key
// (src/disclose.mjs checkTicket) and compare the body.
//
// The file must stay in the auditor's 0600 directory, never in evidence/. The T9 residual
// update waits until the THREAT_MODEL editors finish: a lost archive is still a lost archive.

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { bytesToHex, hexToBytes } from "@qorechain/rdk";
import { canonical, sha256 as digest } from "./sealed.mjs";

const enc = new TextEncoder();

function sha256Hex(bytes) {
  return bytesToHex(digest(bytes));
}

function bodyHash(body) {
  return sha256Hex(enc.encode(canonical(body)));
}

function assertAuditorDir(dir) {
  const parts = path.resolve(dir).split(path.sep);
  if (parts.includes("evidence")) {
    throw new Error("archive holds a content key and must stay in the auditor's 0600 directory, never in evidence/");
  }
}

/**
 * Store an already-opened instruction. Does not decrypt.
 * @param {{seq: number, ciphertext: Uint8Array, contentKey: Uint8Array, body: object}} input
 * @param {string} dir auditor directory, mode 0700. Writes `<seq>.json` at mode 0600.
 */
export function pack({ seq, ciphertext, contentKey, body }, dir) {
  if (!Number.isSafeInteger(seq) || seq < 0) throw new Error("seq must be a safe non-negative integer");
  assertAuditorDir(dir);
  const record = {
    type: "bergwacht-auditor-archive",
    v: 1,
    seq,
    ciphertext: bytesToHex(ciphertext),
    ciphertextHash: sha256Hex(ciphertext),
    contentKey: bytesToHex(contentKey),
    body,
    bodyHash: bodyHash(body),
  };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const file = path.join(dir, `${seq}.json`);
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return record;
}

/**
 * Open an archive offline. Checks sha256(ciphertext) and the canonical body hash.
 * Does not decrypt: the content key is returned as stored.
 * @param {object|string} archive record, or path to the 0600 JSON file
 */
export function open(archive) {
  const rec = typeof archive === "string" ? JSON.parse(readFileSync(archive, "utf8")) : archive;
  const ciphertext = bytesToHex(hexToBytes(rec.ciphertext));
  if (sha256Hex(hexToBytes(ciphertext)) !== rec.ciphertextHash) {
    throw new Error("ciphertext hash mismatch");
  }
  if (bodyHash(rec.body) !== rec.bodyHash) {
    throw new Error("body hash mismatch");
  }
  return { seq: rec.seq, ciphertext, contentKey: rec.contentKey, body: rec.body };
}
