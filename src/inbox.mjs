// Reading a based rollup's inbox back from QoreChain.
//
// The chain keeps only commitments (an accumulator per post); the bytes live in the transactions
// that posted them. The RDK's fetchQledgerEntries re-downloads every post of the rollup on each
// call, which takes minutes on a busy rollup. This index downloads each post once, keeps it on
// disk, fetches only newer blocks afterwards, and checks every range it serves against the
// chain's inbox accumulator exactly like the RDK does, so a node cannot feed us a wrong post.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import {
  EMPTY_INBOX_ACC, encodeQledgerDeposit, qledgerAccumulate, postedDataHash, isRestNotFound,
  QLEDGER_DEPOSIT_POSTER_PREFIX, bytesToHex, hexToBytes, base64ToBytes,
} from "@qorechain/rdk";
import { CHAIN, DIR, rest, ensureDir } from "./lib.mjs";
import { recoverPayloadByHash } from "./inbox-hash.mjs";

const attrs = (ev) => Object.fromEntries((ev.attributes ?? []).map((a) => [a.key, a.value]));

class InboxIndex {
  constructor(rollupId) {
    this.rollupId = rollupId;
    this.file = path.join(DIR, `inbox-${rollupId}.json`);
    this.bySeq = new Map();
    this.maxHeight = 0;
    if (existsSync(this.file)) {
      try {
        const j = JSON.parse(readFileSync(this.file, "utf8"));
        this.maxHeight = j.maxHeight;
        for (const row of j.entries) {
          // [seq, height, poster, hex] or [seq, height, poster, hex, txHash]
          const [seq, height, poster, hex, txHash] = row;
          this.bySeq.set(seq, { seq, height: BigInt(height), poster, payload: hexToBytes(hex), txHash: txHash || undefined });
        }
      } catch { /* rebuild */ }
    }
  }

  save() {
    ensureDir();
    const entries = [...this.bySeq.values()].map((e) => {
      const row = [e.seq, String(e.height), e.poster, bytesToHex(e.payload)];
      if (e.txHash) row.push(e.txHash);
      return row;
    });
    writeFileSync(this.file, JSON.stringify({ maxHeight: this.maxHeight, entries }), { mode: 0o600 });
  }

  /** Fetch posts and deposits from blocks at or after the newest one we have. */
  async refresh() {
    const id = this.rollupId;
    const since = this.maxHeight ? ` AND tx.height>=${this.maxHeight}` : "";
    const opts = { pageLimit: 100, maxPages: 500 };
    let top = this.maxHeight;
    for (const tx of await rest.searchTxs(`rdk_data_posted.rollup_id='${id}'${since}`, opts)) {
      const height = BigInt(String(tx.height ?? "0"));
      const txHash = String(tx.hash ?? tx.txhash ?? tx.transactionHash ?? "");
      const msgs = (tx.tx?.body?.messages ?? []).filter((m) => m["@type"] === "/qorechain.rdk.v1.MsgPostRollupData");
      for (const ev of tx.events ?? []) {
        if (ev.type !== "rdk_data_posted") continue;
        const a = attrs(ev);
        if (a.rollup_id !== id) continue;
        const seq = Number(a.sequence ?? 0);
        const m = msgs.find((x) => bytesToHex(postedDataHash(base64ToBytes(String(x.data ?? "")))) === a.data_hash && String(x.poster) === a.poster);
        let payload;
        if (m) payload = base64ToBytes(String(m.data));
        else {
          // Wrapped / nested post: recover by the hash the chain already committed to.
          payload = recoverPayloadByHash(tx, a.data_hash);
          if (!payload) continue; // accumulator check below catches anything still missing
        }
        this.bySeq.set(seq, { seq, height, poster: a.poster, payload, txHash: txHash || undefined });
      }
      if (Number(height) > top) top = Number(height);
    }
    for (const tx of await rest.searchTxs(`rdk_rollup_deposit.rollup_id='${id}'${since}`, opts)) {
      const height = BigInt(String(tx.height ?? "0"));
      const txHash = String(tx.hash ?? tx.txhash ?? tx.transactionHash ?? "");
      for (const ev of tx.events ?? []) {
        if (ev.type !== "rdk_rollup_deposit") continue;
        const a = attrs(ev);
        if (a.rollup_id !== id) continue;
        const seq = Number(a.sequence ?? 0);
        const amount = BigInt(String(a.amount ?? "0").replace(/uqor$/, ""));
        this.bySeq.set(seq, { seq, height, poster: QLEDGER_DEPOSIT_POSTER_PREFIX + a.depositor, payload: encodeQledgerDeposit(hexToBytes(a.account), amount), txHash: txHash || undefined });
      }
      if (Number(height) > top) top = Number(height);
    }
    this.maxHeight = top;
    this.save();
  }

  /** Entries `from + 1 .. to`, checked against the chain's accumulator at `to`. */
  async range(from, to) {
    from = Number(from); to = Number(to);
    if (to <= from) return [];
    const missing = () => { for (let s = from + 1; s <= to; s++) if (!this.bySeq.has(s)) return true; return false; };
    if (missing()) await this.refresh();
    const entries = [];
    for (let s = from + 1; s <= to; s++) {
      const e = this.bySeq.get(s);
      if (!e) throw new Error(`inbox entry ${s} of ${this.rollupId} was not found in the node's transaction index`);
      entries.push(e);
    }
    const accFrom = await accAt(this.rollupId, from);
    const got = bytesToHex(qledgerAccumulate({ chainId: CHAIN, rollupId: this.rollupId, from: BigInt(from), accFrom, entries }));
    let want;
    try {
      want = (await rest.getPostedData(this.rollupId, to)).inboxAcc;
    } catch (err) {
      if (!isRestNotFound(err)) throw err;
      const inbox = await rest.getInbox(this.rollupId);
      if (Number(inbox.headSequence) === to) want = inbox.headAcc;
    }
    if (!want) throw new Error(`the chain no longer holds the accumulator at ${to}`);
    if (want.replace(/^0x/, "").toLowerCase() !== got) throw new Error(`entries for ${this.rollupId} ${from + 1}..${to} do not match the chain's inbox accumulator`);
    return entries;
  }
}

const indexes = new Map();
const index = (id) => {
  if (!indexes.has(id)) indexes.set(id, new InboxIndex(id));
  return indexes.get(id);
};

/** The inbox accumulator right after post `seq` (0 = before any post). */
export async function accAt(rollupId, seq) {
  if (Number(seq) === 0) return EMPTY_INBOX_ACC;
  const p = await rest.getPostedData(rollupId, seq);
  return p.inboxAcc;
}

/** Entries `from + 1 .. to`, each tagged with its inbox sequence, verified against the chain. */
export async function entriesBetween(rollupId, from, to) {
  return index(rollupId).range(from, to);
}

/** The entries a batch consumed. */
export async function batchEntries(rollupId, batch) {
  return entriesBetween(rollupId, batch.inboxStart, batch.inboxEnd);
}
