// Disclosure tickets: open ONE sealed instruction for a third party (a regulator, a court, a
// counterparty's bank) without handing over anybody's ML-KEM key.
//
// Every envelope encrypts its body under a fresh 32-byte content key, and its header commits to
// that key: keyCommit = SHA-256("qorechain/rdk/private/v1/key" || contentKey). A recipient who
// can open the envelope recovers the content key; the ticket is just (rollup, inbox sequence,
// content key). Anyone holding a ticket fetches the sealed post from QoreChain, checks the key
// against the commitment that is on chain, decrypts the body (AES-256-GCM, header as associated
// data) and checks the binding to the L2 payment that follows it. The ticket opens that one
// payment and nothing else: other envelopes use other content keys, and the recipients' ML-KEM
// secret keys never leave them.

import { ml_kem1024 } from "@noble/post-quantum/ml-kem.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 as nobleSha256 } from "@noble/hashes/sha2.js";
import { gcm } from "@noble/ciphers/aes.js";
import { parseEnvelope, decodeQledgerTx, bytesToHex, hexToBytes } from "@qorechain/rdk";
import { parseInstructionPost, l2TxHash, sha256 } from "./sealed.mjs";

const enc = new TextEncoder();
const ZERO_NONCE = new Uint8Array(12);
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const u32 = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v, false); return b; };
const u64 = (v) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v), false); return b; };
const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The RDK's key commitment (same construction as @qorechain/rdk's private envelopes). */
export const keyCommit = (contentKey) => sha256(concat([enc.encode("qorechain/rdk/private/v1/key"), contentKey]));

function wrapKey(sharedSecret, chainId, rollupId, epoch, member) {
  const c = enc.encode(chainId), r = enc.encode(rollupId), m = enc.encode(member);
  const info = concat([enc.encode("qorechain/rdk/private/v1/wrap"), u32(c.length), c, u32(r.length), r, u64(epoch), u32(m.length), m]);
  return hkdf(nobleSha256, sharedSecret, undefined, info, 32);
}

/** Recover the content key of an envelope as one of its recipients. */
export function recoverContentKey({ envelope, chainId, rollupId, member, decapsulationKey }) {
  const e = parseEnvelope(envelope);
  const entry = e.entries.find((x) => x.member === member);
  if (!entry) throw new Error("this member is not a recipient of the envelope");
  const dk = decapsulationKey.length === 64 ? ml_kem1024.keygen(decapsulationKey).secretKey : decapsulationKey;
  const ss = ml_kem1024.decapsulate(entry.kemCiphertext, dk);
  const contentKey = gcm(wrapKey(ss, chainId, rollupId, e.epoch, member), ZERO_NONCE).decrypt(entry.wrappedKey);
  if (!eq(keyCommit(contentKey), e.keyCommit)) throw new Error("content key does not match the envelope's commitment");
  return contentKey;
}

/**
 * Make a ticket for the sealed post at inbox sequence `seq`.
 * @returns {object} ticket JSON (safe to hand over: it opens only this post)
 */
export function makeTicket({ chainId, rollupId, seq, payload, member, decapsulationKey, issuer, note }) {
  const post = parseInstructionPost(payload);
  if (!post) throw new Error(`post #${seq} is not a sealed instruction`);
  const contentKey = recoverContentKey({ envelope: post.envelope, chainId, rollupId, member, decapsulationKey });
  return {
    type: "bergwacht-disclosure-ticket", v: 1, chainId, rollupId, seq,
    postSha256: bytesToHex(sha256(payload)), l2Tx: bytesToHex(post.txHash),
    contentKey: bytesToHex(contentKey), issuer, note: note ?? "", issuedAt: new Date().toISOString(),
  };
}

/**
 * Check a ticket against the posts as read from QoreChain.
 * @param {object} ticket
 * @param {{poster: string, payload: Uint8Array}} sealedEntry the inbox entry at ticket.seq
 * @param {{poster: string, payload: Uint8Array}} [nextEntry] the entry at ticket.seq + 1
 */
export function checkTicket(ticket, sealedEntry, nextEntry) {
  const checks = { postOnChainMatches: false, keyMatchesCommitment: false, decrypts: false, boundToNextTx: false, sameWallet: false, amountAndPayee: false };
  let body;
  checks.postOnChainMatches = bytesToHex(sha256(sealedEntry.payload)) === ticket.postSha256;
  const post = parseInstructionPost(sealedEntry.payload);
  if (!post) return { valid: false, checks, error: "not a sealed instruction" };
  const e = parseEnvelope(post.envelope);
  const contentKey = hexToBytes(ticket.contentKey);
  checks.keyMatchesCommitment = eq(keyCommit(contentKey), e.keyCommit);
  try {
    body = JSON.parse(new TextDecoder().decode(gcm(contentKey, ZERO_NONCE, e.header).decrypt(e.ciphertext)));
    checks.decrypts = true;
  } catch {
    return { valid: false, checks, error: "does not decrypt" };
  }
  const tx = nextEntry ? decodeQledgerTx(nextEntry.payload) : undefined;
  if (tx) {
    checks.boundToNextTx = bytesToHex(l2TxHash(nextEntry.payload)) === bytesToHex(post.txHash) && body.l2Tx === bytesToHex(post.txHash);
    checks.sameWallet = nextEntry.poster === sealedEntry.poster;
    checks.amountAndPayee = body.amount === String(tx.amount) && body.to === (tx.to ? bytesToHex(tx.to) : tx.recipient);
  }
  return { valid: Object.values(checks).every(Boolean), checks, body, recipients: e.entries.map((x) => x.member) };
}
