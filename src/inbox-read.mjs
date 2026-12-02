// Reading a based rollup's inbox posts out of QoreChain transactions, and checking a range of them
// against the chain's inbox accumulator. No disk and no Node built-ins: the CLI's on-disk index
// (inbox.mjs) and the browser verifier (verify-core.mjs, #150) share this code, so a post the page
// accepts is a post the CLI accepts.

import {
  EMPTY_INBOX_ACC, encodeQledgerDeposit, qledgerAccumulate, postedDataHash, isRestNotFound,
  QLEDGER_DEPOSIT_POSTER_PREFIX, bytesToHex, hexToBytes, base64ToBytes,
} from "@qorechain/rdk";
import { recoverPayloadByHash } from "./inbox-hash.mjs";

const attrs = (ev) => Object.fromEntries((ev.attributes ?? []).map((a) => [a.key, a.value]));
export const txHeight = (tx) => BigInt(String(tx.height ?? "0"));
const txHashOf = (tx) => String(tx.hash ?? tx.txhash ?? tx.transactionHash ?? "");

/** The posts (rdk_data_posted) of `rollupId` in one tx response: [{ seq, height, poster, payload, txHash }]. */
export function postsFromTx(tx, rollupId) {
  const out = [];
  const height = txHeight(tx);
  const txHash = txHashOf(tx);
  const msgs = (tx.tx?.body?.messages ?? []).filter((m) => m["@type"] === "/qorechain.rdk.v1.MsgPostRollupData");
  for (const ev of tx.events ?? []) {
    if (ev.type !== "rdk_data_posted") continue;
    const a = attrs(ev);
    if (a.rollup_id !== rollupId) continue;
    const seq = Number(a.sequence ?? 0);
    const m = msgs.find((x) => bytesToHex(postedDataHash(base64ToBytes(String(x.data ?? "")))) === a.data_hash && String(x.poster) === a.poster);
    let payload;
    if (m) payload = base64ToBytes(String(m.data));
    else {
      // Wrapped / nested post: recover by the hash the chain already committed to.
      payload = recoverPayloadByHash(tx, a.data_hash);
      if (!payload) continue; // the accumulator check catches anything still missing
    }
    out.push({ seq, height, poster: a.poster, payload, txHash: txHash || undefined });
  }
  return out;
}

/** The deposits (rdk_rollup_deposit) of `rollupId` in one tx response, as inbox entries. */
export function depositsFromTx(tx, rollupId) {
  const out = [];
  const height = txHeight(tx);
  const txHash = txHashOf(tx);
  for (const ev of tx.events ?? []) {
    if (ev.type !== "rdk_rollup_deposit") continue;
    const a = attrs(ev);
    if (a.rollup_id !== rollupId) continue;
    const seq = Number(a.sequence ?? 0);
    const amount = BigInt(String(a.amount ?? "0").replace(/uqor$/, ""));
    out.push({ seq, height, poster: QLEDGER_DEPOSIT_POSTER_PREFIX + a.depositor, payload: encodeQledgerDeposit(hexToBytes(a.account), amount), txHash: txHash || undefined });
  }
  return out;
}

/** The inbox accumulator right after post `seq` (0 = before any post). */
export async function accAt(rest, rollupId, seq) {
  if (Number(seq) === 0) return EMPTY_INBOX_ACC;
  const p = await rest.getPostedData(rollupId, seq);
  return p.inboxAcc;
}

/**
 * Entries `from + 1 .. to` out of `bySeq` (Map seq -> entry), checked against the chain's inbox
 * accumulator at `to`, starting from the accumulator at `from`. Throws if one is missing or any
 * byte, poster or height differs from what the chain committed to.
 */
export async function checkedRange({ rest, chainId, rollupId, from, to, bySeq }) {
  from = Number(from); to = Number(to);
  if (to <= from) return [];
  const entries = [];
  for (let s = from + 1; s <= to; s++) {
    const e = bySeq.get(s);
    if (!e) throw new Error(`inbox entry ${s} of ${rollupId} was not found in the node's transaction index`);
    entries.push(e);
  }
  const accFrom = await accAt(rest, rollupId, from);
  const got = bytesToHex(qledgerAccumulate({ chainId, rollupId, from: BigInt(from), accFrom, entries }));
  let want;
  try {
    want = (await rest.getPostedData(rollupId, to)).inboxAcc;
  } catch (err) {
    if (!isRestNotFound(err)) throw err;
    const inbox = await rest.getInbox(rollupId);
    if (Number(inbox.headSequence) === to) want = inbox.headAcc;
  }
  if (!want) throw new Error(`the chain no longer holds the accumulator at ${to}`);
  if (want.replace(/^0x/, "").toLowerCase() !== got) throw new Error(`entries for ${rollupId} ${from + 1}..${to} do not match the chain's inbox accumulator`);
  return entries;
}
