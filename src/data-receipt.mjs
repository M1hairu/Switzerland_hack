// Data receipts: prove a sealed instruction (ciphertext) sits in a finalized batch's data range.
// Works for any Bergwacht payment instruction, paired with the L2 tx hash and optional L1 tx hash.
//
// A data receipt proves INCLUSION: the ciphertext and the L2 payment it names sit, in that order,
// inside one batch's inbox range. It does not prove EXECUTION (the payment may have failed on
// replay, e.g. for lack of funds); only a replay of the batch tells that (#215). It carries no
// plaintext and no key. No Node built-ins: the browser verifier bundles this file.

import { parseInstructionPost, sha256, l2TxHash } from "./sealed.mjs";
import { isFinal } from "./lifecycle.mjs";
import { bytesToHex, decodeQledgerTx } from "@qorechain/rdk";

const enc = new TextEncoder();

/**
 * Build a portable data receipt for inbox sequence `seq`.
 * @param {object} p
 * @param {string} p.chainId
 * @param {string} p.rollupId
 * @param {{seq:number, poster:string, payload:Uint8Array, txHash?:string}[]} p.entries  full range of the covering batch
 * @param {object} p.batch  { batchIndex, status, inboxStart, inboxEnd, stateRoot, dataHash? }
 * @param {boolean} [p.requireFinal=true]  false: a receipt for a batch still in its challenge window
 */
export function makeDataReceipt({ chainId, rollupId, seq, entries, batch, requireFinal = true }) {
  const e = entries.find((x) => Number(x.seq) === Number(seq));
  if (!e) throw new Error(`post #${seq} is not in the provided entries`);
  const post = parseInstructionPost(e.payload);
  if (!post) throw new Error(`post #${seq} is not a sealed instruction`);
  if (requireFinal && !isFinal(batch.status)) throw new Error(`batch ${batch.batchIndex} is ${batch.status}, not final`);
  const next = entries.find((x) => Number(x.seq) === Number(seq) + 1);
  const tx = next ? decodeQledgerTx(next.payload) : undefined;
  return {
    type: "bergwacht-data-receipt",
    v: 1,
    proves: "inclusion",
    chainId,
    rollupId,
    seq: Number(seq),
    postSha256: bytesToHex(sha256(e.payload)),
    l2Tx: bytesToHex(post.txHash),
    poster: e.poster,
    recipients: post.members,
    size: e.payload.length,
    l1Tx: e.txHash ?? null,
    nextL1Tx: next?.txHash ?? null,
    sameL1Tx: Boolean(e.txHash && next?.txHash && e.txHash === next.txHash),
    boundNextIsL2: Boolean(tx),
    nextL2Hash: next && tx ? bytesToHex(l2TxHash(next.payload)) : null,
    batch: {
      index: Number(batch.batchIndex),
      status: batch.status,
      inboxStart: Number(batch.inboxStart),
      inboxEnd: Number(batch.inboxEnd),
      stateRoot: batch.stateRoot,
      dataHash: batch.dataHash ?? null,
    },
    issuedAt: new Date().toISOString(),
  };
}

/** Is inbox sequence `seq` inside the batch's range (inboxStart, inboxEnd]? */
const inRange = (b, seq) => Number(b?.inboxStart) < seq && seq <= Number(b?.inboxEnd);

/**
 * Offline checks that do not need the chain (structure + local consistency).
 * `included`: every check but finality holds (the pair is in the batch); `valid`: included AND final.
 * Neither says the L2 payment executed.
 */
export function checkDataReceiptOffline(receipt, sealedPayload, nextPayload) {
  const seq = Number(receipt?.seq);
  const checks = {
    type: receipt?.type === "bergwacht-data-receipt",
    sameBatch: Number.isSafeInteger(seq) && inRange(receipt?.batch, seq) && inRange(receipt?.batch, seq + 1),
    postHash: false,
    parses: false,
    l2TxMatchesPost: false,
    boundNextIsL2: false,
    nextHashMatches: false,
    sameL1TxField: receipt.sameL1Tx === Boolean(receipt.l1Tx && receipt.nextL1Tx && receipt.l1Tx === receipt.nextL1Tx),
    batchFinal: isFinal(receipt.batch?.status),
  };
  if (sealedPayload) {
    checks.postHash = bytesToHex(sha256(sealedPayload)) === receipt.postSha256;
    const post = parseInstructionPost(sealedPayload);
    checks.parses = Boolean(post);
    if (post) checks.l2TxMatchesPost = bytesToHex(post.txHash) === receipt.l2Tx;
    if (nextPayload && post) {
      const tx = decodeQledgerTx(nextPayload);
      checks.boundNextIsL2 = Boolean(tx);
      checks.nextHashMatches = Boolean(tx) && bytesToHex(l2TxHash(nextPayload)) === receipt.l2Tx;
    }
  }
  const { batchFinal, ...inclusion } = checks;
  return { valid: Object.values(checks).every(Boolean), included: Object.values(inclusion).every(Boolean), checks };
}

/** Stable fingerprint of a receipt body (for tamper demos). */
export function receiptFingerprint(receipt) {
  const { issuedAt: _i, ...rest } = receipt;
  return bytesToHex(sha256(enc.encode(JSON.stringify(rest))));
}
