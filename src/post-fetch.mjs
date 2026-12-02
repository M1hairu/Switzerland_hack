// Page-parallel download of a rollup's inbox posts, for the coverage replay only (#291).
//
// The node's tx search is paged and slow (~10-25 s per 100 txs); the RDK walks the pages one after
// another, which takes about an hour for a 26k-post rollup. Here the pages run in a bounded pool,
// each page is retried with backoff, txs are deduped by hash, and the result is only accepted when
// it is complete: as many txs as the chain's own total, and inbox sequences 1..head with no gap.
// A pageCache file keeps finished pages across runs so a budget stop resumes without re-reading
// them. It writes the same on-disk index file (inbox.mjs) the watchtower reads, so the replay finds
// its posts already there; every range is still checked against the chain's accumulator afterwards.

import { writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { bytesToHex, hexToBytes } from "@qorechain/rdk";
import { postsFromTx, depositsFromTx, txHeight } from "./inbox-read.mjs";

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

/** Posts carry bigint heights and Uint8Array payloads; JSON needs a round-trip that revives both. */
function packTx(t) {
  return {
    hash: t.hash,
    height: Number(t.height),
    es: (t.es || []).map((e) => ({
      seq: Number(e.seq),
      height: Number(e.height),
      poster: e.poster,
      payload: bytesToHex(e.payload instanceof Uint8Array ? e.payload : new Uint8Array(e.payload || [])),
      ...(e.txHash ? { txHash: e.txHash } : {}),
    })),
  };
}
function unpackTx(t) {
  return {
    hash: t.hash,
    height: Number(t.height),
    es: (t.es || []).map((e) => ({
      seq: Number(e.seq),
      height: Number(e.height),
      poster: e.poster,
      payload: typeof e.payload === "string" ? hexToBytes(e.payload) : new Uint8Array(e.payload || []),
      ...(e.txHash ? { txHash: e.txHash } : {}),
    })),
  };
}
function packDoc(doc) {
  const pages = {};
  for (const [k, txs] of Object.entries(doc.pages || {})) pages[k] = txs.map(packTx);
  return { ...doc, pages, ...(doc.txs ? { txs: doc.txs.map(packTx) } : {}) };
}
function unpackDoc(doc) {
  if (!doc) return null;
  const pages = {};
  for (const [k, txs] of Object.entries(doc.pages || {})) pages[k] = (txs || []).map(unpackTx);
  return { ...doc, pages, ...(doc.txs ? { txs: doc.txs.map(unpackTx) } : {}) };
}

function readCache(file) {
  if (!file || !existsSync(file)) return null;
  try { return unpackDoc(JSON.parse(readFileSync(file, "utf8"))); } catch { return null; }
}

function savePageCache(file, doc) {
  if (!file) return;
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(packDoc(doc)), { mode: 0o600 });
}

/**
 * Union page maps from two #291 page-cache docs (same total/limit). Used to combine IR630 + VPS shards.
 * @returns {{ total:number, limit:number, pages:Record<string, object[]>, complete:boolean }}
 */
export function mergePageCaches(a, b) {
  if (!a || !b) throw new Error("mergePageCaches needs two cache docs");
  if (a.total !== b.total || a.limit !== b.limit) throw new Error(`cache mismatch total/limit ${a.total}/${a.limit} vs ${b.total}/${b.limit}`);
  const pages = { ...a.pages, ...b.pages };
  const pageCount = Math.max(1, Math.ceil(a.total / a.limit));
  let complete = true;
  for (let p = 1; p <= pageCount; p++) if (!pages[String(p)]) { complete = false; break; }
  return { total: a.total, limit: a.limit, pages, complete };
}

/**
 * @param {{getPage:(page:number, limit:number)=>Promise<{txs:{hash:string}[], total:number}>, limit?:number, concurrency?:number, retries?:number, backoffMs?:number, onProgress?:(done:number,pages:number)=>void, pageCache?:{file:string}, deadline?:number, pageFrom?:number, pageTo?:number}} o
 * @returns {Promise<{txs:object[], total:number, pages:number, partial?:boolean, have?:number}>}
 */
export async function fetchAllPages({ getPage, limit = 100, concurrency = 6, retries = 6, backoffMs = 1000, onProgress, pageCache, deadline, pageFrom, pageTo }) {
  const cacheFile = pageCache?.file;
  const budgetErr = () => new Error("run budget exhausted: inbox history scan unfinished");
  const withRetry = async (page) => {
    for (let attempt = 0; ; attempt++) {
      if (deadline !== undefined && Date.now() > deadline) throw budgetErr();
      try { return await getPage(page, limit); }
      catch (e) {
        if (/budget|deadline|unfinished/i.test(String(e?.message || e))) throw e;
        if (attempt >= retries) throw e;
        await sleepMs(backoffMs * 2 ** attempt);
      }
    }
  };

  const cached = readCache(cacheFile);
  if (cached?.complete === true && cached.limit === limit && Array.isArray(cached.txs) && Number.isInteger(cached.total) && cached.txs.length === cached.total) {
    return { txs: cached.txs, total: cached.total, pages: Math.max(1, Math.ceil(cached.total / limit)) };
  }

  let total = (cached?.limit === limit && Number.isInteger(cached.total)) ? cached.total : undefined;
  const pagesMap = (cached?.limit === limit && cached.pages && typeof cached.pages === "object") ? { ...cached.pages } : {};

  if (total === undefined || !pagesMap["1"]) {
    if (deadline !== undefined && Date.now() > deadline) throw budgetErr();
    const first = await withRetry(1);
    total = Number(first.total);
    pagesMap["1"] = first.txs;
  }
  if (!Number.isInteger(total) || total < 0) throw new Error("the node did not report a tx count");

  const pageCount = Math.max(1, Math.ceil(total / limit));
  const from = pageFrom !== undefined ? Math.max(1, Number(pageFrom)) : 1;
  const to = pageTo !== undefined ? Math.min(pageCount, Number(pageTo)) : pageCount;
  if (from > to) throw new Error(`pageFrom ${from} > pageTo ${to}`);
  const partial = pageFrom !== undefined || pageTo !== undefined;
  const missing = [];
  for (let p = from; p <= to; p++) if (!pagesMap[String(p)]) missing.push(p);
  // Always keep page 1 if we had to learn total and the caller's range skipped it — already stored above.
  savePageCache(cacheFile, { total, limit, pages: pagesMap });

  let next = 0;
  let done = (to - from + 1) - missing.length;
  onProgress?.(done, to - from + 1);
  const worker = async () => {
    while (next < missing.length) {
      if (deadline !== undefined && Date.now() > deadline) throw budgetErr();
      const p = missing[next++];
      pagesMap[String(p)] = (await withRetry(p)).txs;
      savePageCache(cacheFile, { total, limit, pages: pagesMap });
      onProgress?.(++done, to - from + 1);
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(0, missing.length)) }, worker));
  } catch (e) {
    savePageCache(cacheFile, { total, limit, pages: pagesMap });
    throw e;
  }

  const have = Object.keys(pagesMap).length;
  if (partial) {
    savePageCache(cacheFile, { total, limit, pages: pagesMap });
    return { txs: [], total, pages: pageCount, partial: true, have };
  }

  const byHash = new Map();
  for (let p = 1; p <= pageCount; p++) {
    for (const t of pagesMap[String(p)] || []) byHash.set(t.hash, t);
  }
  if (byHash.size !== total) throw new Error(`incomplete: ${byHash.size} of ${total} txs`);
  const txs = [...byHash.values()];
  savePageCache(cacheFile, { total, limit, pages: pagesMap, complete: true, txs });
  return { txs, total, pages: pageCount };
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
 * `pageCacheDir` + `deadline` make the tx-search itself resumable within an RPC budget (#291).
 */
export async function prefillInbox({ rest, rollupId, dir, concurrency = 6, log = () => {}, pageCacheDir, deadline }) {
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
    const cache = pageCacheDir ? { file: path.join(pageCacheDir, `${rollupId}-${ev}.pages.json`) } : undefined;
    const r = await fetchAllPages({
      getPage, concurrency, deadline, pageCache: cache,
      onProgress: (d, p) => { if (d % 10 === 0 || d === p) log(`${ev}: page ${d}/${p}`); },
    });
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
