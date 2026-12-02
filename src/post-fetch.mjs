// Page-parallel download of a rollup's inbox posts, for the coverage replay only (#291).
//
// The node's tx search is paged and slow (~10-15 s per 100 txs); the RDK walks the pages one after
// another, which takes about an hour for a 26k-post rollup. Here the pages run in a bounded pool,
// each page is retried with backoff, txs are deduped by hash, and the result is only accepted when
// it is complete: as many txs as the chain's own total, and inbox sequences 1..head with no gap.
// It writes the same on-disk index file (inbox.mjs) the watchtower reads, so the replay finds its
// posts already there; every range is still checked against the chain's accumulator afterwards.

import { writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { bytesToHex } from "@qorechain/rdk";
import { postsFromTx, depositsFromTx, txHeight } from "./inbox-read.mjs";

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {{getPage:(page:number, limit:number)=>Promise<{txs:{hash:string}[], total:number}>, limit?:number, concurrency?:number, retries?:number, backoffMs?:number, onProgress?:(done:number,pages:number)=>void}} o
 * @returns {Promise<{txs:object[], total:number, pages:number}>}
 */
export async function fetchAllPages({ getPage, limit = 100, concurrency = 6, retries = 6, backoffMs = 1000, onProgress }) {
  const withRetry = async (page) => {
    for (let attempt = 0; ; attempt++) {
      try { return await getPage(page, limit); }
      catch (e) {
        if (attempt >= retries) throw e;
        await sleepMs(backoffMs * 2 ** attempt);
      }
    }
  };
  const first = await withRetry(1);
  const total = Number(first.total);
  if (!Number.isInteger(total) || total < 0) throw new Error("the node did not report a tx count");
  const pages = Math.max(1, Math.ceil(total / limit));
  const byHash = new Map();
  const add = (txs) => { for (const t of txs) byHash.set(t.hash, t); };
  add(first.txs);
  let next = 2, done = 1;
  const worker = async () => {
    while (next <= pages) {
      const p = next++;
      add((await withRetry(p)).txs);
      onProgress?.(++done, pages);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(0, pages - 1)) }, worker));
  if (byHash.size !== total) throw new Error(`incomplete: ${byHash.size} of ${total} txs`);
  return { txs: [...byHash.values()], total, pages };
}

/** Inbox sequences must be exactly 1..head: no gap, no duplicate, none beyond the head. */
export function assertContiguous(seqs, head) {
  const seen = new Set();
  for (const s of seqs) {
    if (seen.has(s)) throw new Error(`duplicate inbox sequence ${s}`);
    if (s > head) throw new Error(`inbox sequence ${s} beyond the chain head ${head}`);
    seen.add(s);
  }
  for (let s = 1; s <= head; s++) if (!seen.has(s)) throw new Error(`missing inbox sequence ${s} of ${head}`);
}

/**
 * Download every post and deposit of `rollupId` in parallel and write the index file
 * `<dir>/inbox-<id>.json`. Skips when a complete index is already there.
 */
export async function prefillInbox({ rest, rollupId, dir, concurrency = 6, log = () => {} }) {
  const file = path.join(dir, `inbox-${rollupId}.json`);
  const head = Number((await rest.getInbox(rollupId)).headSequence);
  if (existsSync(file)) {
    try {
      const j = JSON.parse(readFileSync(file, "utf8"));
      assertContiguous(j.entries.map((e) => e[0]), head);
      if (j.entries.length === head) return { head, reused: true };
    } catch { /* refetch */ }
  }
  const entries = new Map();
  let maxHeight = 0;
  for (const [ev, extract] of [["rdk_data_posted", postsFromTx], ["rdk_rollup_deposit", depositsFromTx]]) {
    const q = `${ev}.rollup_id='${rollupId}'`;
    const getPage = async (page, limit) => {
      const body = await rest.get(`/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(q)}&page=${page}&limit=${limit}&order_by=ORDER_BY_ASC`);
      const txs = (body.tx_responses ?? []).map((tx) => {
        const es = extract(tx, rollupId);
        return { hash: String(tx.txhash ?? tx.hash ?? ""), height: Number(txHeight(tx)), es };
      });
      return { txs, total: Number(body.total ?? 0) };
    };
    const r = await fetchAllPages({ getPage, concurrency, onProgress: (d, p) => { if (d % 10 === 0 || d === p) log(`${ev}: page ${d}/${p}`); } });
    for (const t of r.txs) {
      maxHeight = Math.max(maxHeight, t.height);
      for (const e of t.es) entries.set(e.seq, e);
    }
  }
  assertContiguous([...entries.keys()], head);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const rows = [...entries.values()].map((e) => { const r = [e.seq, String(e.height), e.poster, bytesToHex(e.payload)]; if (e.txHash) r.push(e.txHash); return r; });
  writeFileSync(file, JSON.stringify({ maxHeight, entries: rows }), { mode: 0o600 });
  return { head, reused: false };
}
