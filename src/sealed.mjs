// Sealed payment instructions: the confidential half of a Bergwacht payment.
//
// A payment on Bergwacht is two posts to the rollup's based inbox on QoreChain:
//
//   1. the L2 transaction itself (qledger-v1, signed with the payer's ML-DSA-44 key).
//      Amounts and accounts are public, so anyone can re-execute the rollup and prove fraud.
//   2. a sealed instruction: the invoice reference, memo and counterparty details, encrypted
//      with ML-KEM-1024 to the payer, the payee and the auditor, using the keys each of them
//      registered in QoreChain's KEM registry.
//
// The instruction rides in the same inbox, so the batch's data_hash commits to it and the chain
// keeps it available, in order, next to the payment. qledger-v1 execution skips any post that is
// not a well-formed L2 transaction, so the sealed post never changes the state root and never
// breaks a fraud proof.
//
// Binding: the payer broadcasts the sealed instruction and the L2 transaction as two messages of ONE
// QoreChain transaction, hybrid-signed (secp256k1 + ML-DSA-87). They land atomically, from the same
// poster, at consecutive inbox sequences. The post starts with the SHA-256 of the L2 transaction
// it belongs to. A verifier accepts an instruction only when the very next inbox entry is that L2
// transaction from the same poster, and the decrypted amount and payee match it. Nobody else can
// produce that pair, because the chain verified both signatures of the poster.

import { sha256 as nobleSha256 } from "@noble/hashes/sha2.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import {
  sealEnvelope, openEnvelope, parseEnvelope, kemKeyFingerprint, encodeQledgerTx, decodeQledgerTx, qledgerAccountId,
  bytesToHex, hexToBytes, QLEDGER_MAX_POST_BYTES,
} from "@qorechain/rdk";

export const MAGIC = new TextEncoder().encode("BWSI");
/** v1: JSON plaintext. v2: ML-DSA-44 sig (2420 B) ‖ JSON — payer authenticates memo/ref; ≤1 KEM recipient. */
export const VERSION = 1;
export const VERSION_SIGNED = 2;
export const PAYER_SIG_LEN = 2420;
export const MAX_SIGNED_RECIPIENTS = 1;
const enc = new TextEncoder();
const dec = new TextDecoder();

// @noble/hashes, not node:crypto: the same code runs in the browser verifier (web/verify, #150).
export const sha256 = (b) => nobleSha256(b);

/** SHA-256 of an encoded L2 transaction: the id a sealed instruction points at. */
export function l2TxHash(txOrBytes) {
  const bytes = txOrBytes instanceof Uint8Array ? txOrBytes : encodeQledgerTx(txOrBytes);
  return sha256(bytes);
}

/** Canonical JSON (sorted keys) so the signed body hash is stable.
 *  Throws TypeError on undefined, bigint, NaN, ±Infinity and cycles: values
 *  JSON.stringify would drop or turn into null, which would change a signed body. */
export function canonical(obj) {
  const stack = new WeakSet();
  const walk = (value) => {
    if (value === undefined) throw new TypeError("canonical: undefined");
    if (typeof value === "bigint") throw new TypeError("canonical: bigint");
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new TypeError("canonical: non-finite number");
    }
    if (typeof value === "object" && value !== null) {
      if (stack.has(value)) throw new TypeError("canonical: cycle");
      stack.add(value);
      try {
        if (Array.isArray(value)) {
          const parts = [];
          for (let i = 0; i < value.length; i++) parts.push(walk(value[i]));
          return `[${parts.join(",")}]`;
        }
        return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${walk(value[k])}`).join(",")}}`;
      } finally {
        stack.delete(value);
      }
    }
    return JSON.stringify(value);
  };
  return walk(obj);
}

/**
 * Seal an instruction for an L2 transaction.
 * @param {object} p
 * @param {string} p.chainId
 * @param {string} p.rollupId
 * @param {Uint8Array} p.txBytes        the encoded L2 transaction (as posted)
 * @param {object} p.body               { ref, memo, ... } free-form, small
 * @param {{member: string, encapsulationKey: Uint8Array|string}[]} p.recipients
 * @returns {Uint8Array} the post: MAGIC | VERSION | txHash | envelope
 */
export function sealInstruction({ chainId, rollupId, txBytes, body, recipients, random, signer }) {
  const tx = decodeQledgerTx(txBytes);
  if (!tx) throw new Error("not an L2 transaction");
  const txHash = l2TxHash(txBytes);
  const ver = signer ? VERSION_SIGNED : VERSION;
  if (signer && recipients.length > MAX_SIGNED_RECIPIENTS) {
    throw new Error(`signed instructions fit at most ${MAX_SIGNED_RECIPIENTS} ML-KEM recipient (sig is ${PAYER_SIG_LEN} B); seal to the counterparty`);
  }
  const full = {
    ...body,
    v: ver,
    l2Tx: bytesToHex(txHash),
    amount: String(tx.amount),
    kind: tx.to ? "transfer" : "withdraw",
    to: tx.to ? bytesToHex(tx.to) : tx.recipient,
    nonce: String(tx.nonce),
  };
  const json = enc.encode(JSON.stringify(full));
  let plaintext;
  if (signer) {
    const sig = ml_dsa44.sign(json, signer.secretKey);
    if (sig.length !== PAYER_SIG_LEN) throw new Error(`unexpected ML-DSA-44 sig length ${sig.length}`);
    plaintext = new Uint8Array(sig.length + json.length);
    plaintext.set(sig, 0);
    plaintext.set(json, sig.length);
  } else {
    plaintext = json;
  }
  const envelope = sealEnvelope({ chainId, rollupId, epoch: 0, recipients, plaintext, random });
  const post = new Uint8Array(MAGIC.length + 1 + 32 + envelope.length);
  post.set(MAGIC, 0);
  post[MAGIC.length] = ver;
  post.set(txHash, MAGIC.length + 1);
  post.set(envelope, MAGIC.length + 33);
  if (post.length > QLEDGER_MAX_POST_BYTES) {
    throw new Error(`sealed instruction is ${post.length} bytes, the inbox takes ${QLEDGER_MAX_POST_BYTES}: shorten the memo or seal to fewer recipients`);
  }
  return post;
}

/** Parse a post. `undefined` when it is not a sealed instruction (e.g. an L2 tx or a deposit). */
export function parseInstructionPost(input) {
  const b = input instanceof Uint8Array ? input : hexToBytes(input);
  if (b.length < MAGIC.length + 33) return undefined;
  for (let i = 0; i < MAGIC.length; i++) if (b[i] !== MAGIC[i]) return undefined;
  const ver = b[MAGIC.length];
  if (ver !== VERSION && ver !== VERSION_SIGNED) return undefined;
  const txHash = b.slice(MAGIC.length + 1, MAGIC.length + 33);
  const envelope = b.slice(MAGIC.length + 33);
  let parsed;
  try {
    parsed = parseEnvelope(envelope);
  } catch {
    return undefined;
  }
  return { txHash, envelope, version: ver, signed: ver === VERSION_SIGNED, members: parsed.entries.map((e) => e.member), fingerprints: parsed.entries.map((e) => bytesToHex(e.fingerprint)) };
}

function splitPlaintext(plain, signed) {
  if (!signed) return { body: JSON.parse(dec.decode(plain)), sig: null, jsonBytes: plain };
  if (plain.length <= PAYER_SIG_LEN) throw new Error("signed instruction plaintext too short");
  const sig = plain.slice(0, PAYER_SIG_LEN);
  const jsonBytes = plain.slice(PAYER_SIG_LEN);
  return { body: JSON.parse(dec.decode(jsonBytes)), sig, jsonBytes };
}

/**
 * Open a sealed instruction as `member` and check it against its L2 transaction.
 * The BWSI prefix is outside the envelope AEAD, so a flipped tx hash still decrypts.
 * That plaintext is refused: the hash in the prefix must be the one the body names.
 * @returns {{ body: object, checks: Record<string, boolean>, valid: boolean }}
 * @throws if the post is not a sealed instruction, the envelope does not open,
 *   or the prefix tx hash does not match the plaintext.
 */
export function openInstruction({ chainId, rollupId, post, member, decapsulationKey, txBytes }) {
  const p = typeof post === "object" && post.envelope ? post : parseInstructionPost(post);
  if (!p) throw new Error("not a sealed instruction");
  const plain = openEnvelope({ envelope: p.envelope, chainId, rollupId, member, decapsulationKey });
  const signed = Boolean(p.signed);
  const { body, sig, jsonBytes } = splitPlaintext(plain, signed);
  if (body?.l2Tx !== bytesToHex(p.txHash)) throw new Error("sealed instruction header does not match its plaintext");
  const checks = { txHashMatchesPost: false, amountMatches: false, payeeMatches: false };
  if (signed) checks.payerSig = false;
  checks.txHashMatchesPost = body.l2Tx === bytesToHex(p.txHash);
  if (txBytes) {
    const tx = decodeQledgerTx(txBytes);
    checks.txHashMatchesPost = checks.txHashMatchesPost && bytesToHex(l2TxHash(txBytes)) === body.l2Tx;
    if (tx) {
      checks.amountMatches = body.amount === String(tx.amount);
      checks.payeeMatches = body.to === (tx.to ? bytesToHex(tx.to) : tx.recipient);
      if (signed && sig) checks.payerSig = ml_dsa44.verify(sig, jsonBytes, tx.publicKey);
    }
  }
  return { body, checks, valid: Object.values(checks).every(Boolean), signed };
}

/**
 * Pair every sealed instruction in a list of inbox entries with its L2 transaction.
 *
 * An instruction at position i is bound to entry i+1 only when ALL hold:
 *   1. there is an entry after it;
 *   2. both were posted by the same wallet (one hybrid-signed QoreChain tx);
 *   3. entry i+1 is an L2 transaction;
 *   4. its SHA-256 is the one the instruction names;
 *   5. both are in the same L1 transaction (when both carry an L1 tx hash);
 *   6. that L2 transaction actually executed (a replayed copy never pairs);
 *   7. the wallet is the one linked to the tx's L2 account by a link post
 *      (ML-DSA-44 signature by the L2 key over the wallet address).
 * Without `executed`/`links` (e.g. offline), rules 6 and 7 are skipped and the pair has `ownerChecked: false`.
 *
 * @param {{poster: string, payload: Uint8Array}[]} entries in inbox order
 * @param {{ executed?: boolean[], links?: Map<string,string> }} [ctx]
 */
export function pairInstructions(entries, ctx = {}) {
  const { executed, links } = ctx;
  const pairs = [];
  const unbound = [];
  const bareTxs = [];
  const used = new Set();
  for (let i = 0; i < entries.length; i++) {
    const post = parseInstructionPost(entries[i].payload);
    if (!post) continue;
    const next = entries[i + 1];
    const poster = entries[i].poster;
    const tx = next ? decodeQledgerTx(next.payload) : undefined;
    let reason;
    if (!next) reason = "no entry after it";
    else if (next.poster !== poster) reason = "next entry has another poster";
    else if (!tx) reason = "next entry is not an L2 transaction";
    else if (bytesToHex(l2TxHash(next.payload)) !== bytesToHex(post.txHash)) reason = "next L2 transaction has another hash";
    else if (entries[i].txHash && next.txHash && entries[i].txHash !== next.txHash) reason = "next entry is in another L1 transaction";
    else if (executed && !executed[i + 1]) {
      unbound.push({ i, post, poster, txDidNotExecute: true, reason: "the L2 transaction did not execute (replayed or invalid)" });
      continue;
    }
    else if (links && links.get(senderId(tx)) !== poster) reason = "poster is not the wallet linked to the payer's L2 account";
    if (reason) { unbound.push({ i, post, poster, reason }); continue; }
    pairs.push({
      i, post, txBytes: next.payload, poster,
      ownerChecked: Boolean(links && executed),
      sameL1Tx: Boolean(entries[i].txHash && next.txHash && entries[i].txHash === next.txHash),
      l1Tx: entries[i].txHash ?? null,
    });
    used.add(i + 1);
  }
  for (let i = 0; i < entries.length; i++) {
    if (used.has(i) || entries[i].poster.startsWith("deposit:")) continue;
    if (!decodeQledgerTx(entries[i].payload)) continue;
    if (executed && !executed[i]) continue; // a replay or invalid tx moved nothing: not a payment
    bareTxs.push({ i, txBytes: entries[i].payload, poster: entries[i].poster });
  }
  return { pairs, unbound, bareTxs };
}

const senderId = (tx) => bytesToHex(qledgerAccountId(tx.publicKey, tx.scheme));

/** Recipients for an instruction, with their ML-KEM-1024 keys as registered on chain. */
export async function recipientsFromChain(rest, addresses) {
  const out = [];
  for (const member of addresses) {
    const k = await rest.getKemKey(member);
    if (!k) throw new Error(`${member} has no ML-KEM-1024 key on chain: run  bergwacht keys`);
    out.push({ member, encapsulationKey: k.publicKey });
  }
  return out;
}

export { kemKeyFingerprint };
