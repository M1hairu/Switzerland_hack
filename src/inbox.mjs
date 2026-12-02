// Reading a based rollup's inbox back from QoreChain.
//
// The chain keeps only commitments (an accumulator per post); the bytes live in the transactions
// that posted them. The RDK's fetchQledgerEntries re-downloads every post of the rollup on each
// call, which takes minutes on a busy rollup. This index downloads each post once, keeps it on
// disk, fetches only newer blocks afterwards, and checks every range it serves against the
// chain's inbox accumulator exactly like the RDK does, so a node cannot feed us a wrong post.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { bytesToHex, hexToBytes } from "@qorechain/rdk";
import { CHAIN, DIR, rest, ensureDir } from "./lib.mjs";
import { queryRollupId } from "./check-status.mjs";
import { postsFromTx, depositsFromTx, txHeight, checkedRange, accAt as accAtOn } from "./inbox-read.mjs";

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
      for (const e of postsFromTx(tx, id)) this.bySeq.set(e.seq, e);
      if (Number(txHeight(tx)) > top) top = Number(txHeight(tx));
    }
    for (const tx of await rest.searchTxs(`rdk_rollup_deposit.rollup_id='${id}'${since}`, opts)) {
      for (const e of depositsFromTx(tx, id)) this.bySeq.set(e.seq, e);
      if (Number(txHeight(tx)) > top) top = Number(txHeight(tx));
    }
    this.maxHeight = top;
    this.save();
  }

  /** Entries `from + 1 .. to`, checked against the chain's accumulator at `to`. */
  async range(from, to) {
    from = Number(from); to = Number(to);
    if (to <= from) return [];
    const missing = () => { for (let s = from + 1; s <= to; s++) if (!this.bySeq.has(s)) return true; return false; };
    // one scan at a time: concurrent range reads (replay prefetch, #291) share it instead of each paging the whole history
    if (missing()) await (this.scanning ??= this.refresh().finally(() => { this.scanning = undefined; }));
    return checkedRange({ rest, chainId: CHAIN, rollupId: this.rollupId, from, to, bySeq: this.bySeq });
  }
}

const indexes = new Map();
const index = (id) => {
  if (!queryRollupId(id)) throw new Error(`bad rollup id: ${JSON.stringify(id)}`);
  if (!indexes.has(id)) indexes.set(id, new InboxIndex(id));
  return indexes.get(id);
};

/** The inbox accumulator right after post `seq` (0 = before any post). */
export async function accAt(rollupId, seq) {
  if (!queryRollupId(rollupId)) throw new Error(`bad rollup id: ${JSON.stringify(rollupId)}`);
  return accAtOn(rest, rollupId, seq);
}

/** Entries `from + 1 .. to`, each tagged with its inbox sequence, verified against the chain. */
export async function entriesBetween(rollupId, from, to) {
  return index(rollupId).range(from, to);
}

/** The entries a batch consumed. */
export async function batchEntries(rollupId, batch) {
  return entriesBetween(rollupId, batch.inboxStart, batch.inboxEnd);
}
