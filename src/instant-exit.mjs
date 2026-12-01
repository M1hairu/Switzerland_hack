// Instant-exit attestation codec for BergwachtExitVault.
// Watchtower signs exit messages (ML-DSA-87) and posts them to the rollup inbox;
// anyone relays them into vault.front. Domains match contracts/BergwachtExitVault.sol.

import { QLEDGER_MAX_POST_BYTES, bech32ToHex, bytesToHex, hexToBytes } from "@qorechain/rdk";
import { pqcSign, pqcVerify } from "@qorechain/sdk";
import { EXIT_DOMAIN, computeExitAddress, feeWei } from "./exit-vault.mjs";

export { EXIT_DOMAIN };
export const ATTEST_MAGIC = "bergwacht/instant-exit/v1/attest";
export const ML_DSA_87_SIG_LEN = 4627;
export const EVM_CHAIN_ID_DIANA = 9800;

const enc = new TextEncoder();
const norm = (h) => String(h).toLowerCase().replace(/^0x/, "");

function u64(n) {
  const v = BigInt(n);
  if (v < 0n || v > 0xffff_ffff_ffff_ffffn) throw new Error(`u64 out of range: ${v}`);
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v);
  return b;
}

function fixedHex(h, bytes, what) {
  const s = norm(h);
  if (!new RegExp(`^[0-9a-f]{${bytes * 2}}$`).test(s)) throw new Error(`${what} must be ${bytes} bytes of hex`);
  return hexToBytes(s);
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** 20-byte recipient hex from a canonical qor1. */
export function recipientHex(qor1) {
  const h = norm(bech32ToHex(qor1));
  if (h.length !== 40) throw new Error(`${qor1} is not a 20-byte address`);
  return h;
}

/**
 * Bytes the vault checks in exitMessage — must match Solidity abi.encodePacked layout:
 * EXIT_DOMAIN | u64 evmChainId | vault20 | u64 len | chainId | u64 len | rollupId
 * | u64 batchIndex | stateRoot32 | u64 withdrawalIndex | u64 amountUqor | exitAddress20 | u64 deadline
 */
export function exitMessageBytes(target, claim) {
  const chain = enc.encode(target.chainId);
  const rollup = enc.encode(target.rollupId);
  return concat([
    enc.encode(EXIT_DOMAIN),
    u64(target.evmChainId ?? EVM_CHAIN_ID_DIANA),
    fixedHex(target.vault, 20, "vault"),
    u64(chain.length), chain,
    u64(rollup.length), rollup,
    u64(claim.batchIndex),
    fixedHex(claim.stateRoot, 32, "stateRoot"),
    u64(claim.withdrawalIndex),
    u64(claim.amountUqor),
    fixedHex(claim.exitAddress, 20, "exitAddress"),
    u64(claim.deadline),
  ]);
}

export function signExitClaim(target, secretKey, claim) {
  return { claim, signature: pqcSign(secretKey, exitMessageBytes(target, claim)) };
}

export function verifyExitClaim(target, publicKeyHex, signed) {
  try {
    return pqcVerify(hexToBytes(norm(publicKeyHex)), exitMessageBytes(target, signed.claim), signed.signature);
  } catch {
    return false;
  }
}

/**
 * Inbox payload:
 * ATTEST_MAGIC | vault20 | member20 | u16 n | n × (batchIndex|stateRoot|withdrawalIndex|amount|exitAddress|deadline|sig)
 */
export function encodeAttestation({ vault, member, claims }) {
  if (!claims.length || claims.length > 0xffff) throw new Error("attestation needs 1..65535 claims");
  const n = new Uint8Array(2);
  new DataView(n.buffer).setUint16(0, claims.length);
  const parts = [enc.encode(ATTEST_MAGIC), fixedHex(vault, 20, "vault"), fixedHex(member, 20, "member"), n];
  for (const { claim: c, signature } of claims) {
    if (signature.length !== ML_DSA_87_SIG_LEN) throw new Error(`signature must be ${ML_DSA_87_SIG_LEN} B`);
    parts.push(
      u64(c.batchIndex),
      fixedHex(c.stateRoot, 32, "stateRoot"),
      u64(c.withdrawalIndex),
      u64(c.amountUqor),
      fixedHex(c.exitAddress, 20, "exitAddress"),
      u64(c.deadline),
      signature,
    );
  }
  return concat(parts);
}

const CLAIM_LEN = 8 + 32 + 8 + 8 + 20 + 8 + ML_DSA_87_SIG_LEN;
const ATTEST_HEAD = ATTEST_MAGIC.length + 20 + 20 + 2;
export const MAX_CLAIMS_PER_POST = Math.max(1, Math.floor((QLEDGER_MAX_POST_BYTES - ATTEST_HEAD) / CLAIM_LEN));

export function attestationPosts(att) {
  const posts = [];
  for (let i = 0; i < att.claims.length; i += MAX_CLAIMS_PER_POST) {
    const p = encodeAttestation({ ...att, claims: att.claims.slice(i, i + MAX_CLAIMS_PER_POST) });
    if (p.length > QLEDGER_MAX_POST_BYTES) throw new Error(`attestation ${p.length} B exceeds ${QLEDGER_MAX_POST_BYTES}`);
    posts.push(p);
  }
  return posts;
}

export function decodeAttestation(bytes) {
  const magic = enc.encode(ATTEST_MAGIC);
  const head = magic.length + 20 + 20 + 2;
  if (bytes.length < head + CLAIM_LEN) return undefined;
  for (let i = 0; i < magic.length; i++) if (bytes[i] !== magic[i]) return undefined;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = magic.length;
  const vault = `0x${bytesToHex(bytes.subarray(o, o + 20))}`;
  o += 20;
  const member = bytesToHex(bytes.subarray(o, o + 20));
  o += 20;
  const n = dv.getUint16(o);
  o += 2;
  if (bytes.length !== head + n * CLAIM_LEN) return undefined;
  const claims = [];
  for (let k = 0; k < n; k++) {
    const batchIndex = Number(dv.getBigUint64(o));
    const stateRoot = bytesToHex(bytes.subarray(o + 8, o + 40));
    const withdrawalIndex = Number(dv.getBigUint64(o + 40));
    const amountUqor = dv.getBigUint64(o + 48);
    const exitAddress = bytesToHex(bytes.subarray(o + 56, o + 76));
    const deadline = Number(dv.getBigUint64(o + 76));
    const signature = bytes.subarray(o + 84, o + 84 + ML_DSA_87_SIG_LEN);
    o += CLAIM_LEN;
    claims.push({ claim: { batchIndex, stateRoot, withdrawalIndex, amountUqor, exitAddress, deadline }, signature: Uint8Array.from(signature) });
  }
  return { vault, member, claims };
}

/**
 * Build claims for withdrawals whose recipient is the vault's CREATE2 exit address for `payout`.
 * @param {object} p
 * @param {string} p.vault
 * @param {string} p.initCodeHash  keccak of BergwachtExitAddress creation code
 * @param {string} p.payout  0x EVM payout
 * @param {number} p.batchIndex
 * @param {string} p.stateRoot
 * @param {{ index: number|string|bigint, recipient: string, amount: string|bigint|number }[]} p.withdrawals
 * @param {number} p.deadline  unix seconds
 */
export async function claimsForExitAddress(p) {
  const exitAddr = await computeExitAddress(p.vault, p.payout, p.initCodeHash);
  const exitQor = null; // matching is on 20-byte hex vs bech32 recipient
  const exitHex = norm(exitAddr);
  const out = [];
  for (const w of p.withdrawals) {
    let recipHex;
    try { recipHex = recipientHex(w.recipient); } catch { continue; }
    if (recipHex !== exitHex) continue;
    out.push({
      batchIndex: Number(p.batchIndex),
      stateRoot: norm(p.stateRoot),
      withdrawalIndex: Number(w.index),
      amountUqor: BigInt(w.amount),
      exitAddress: exitHex,
      deadline: p.deadline,
    });
  }
  return { exitAddress: exitAddr, claims: out, feePreview: out.map((c) => feeWei(c.amountUqor, p.feeBps ?? 50)) };
}

export { computeExitAddress, feeWei };
