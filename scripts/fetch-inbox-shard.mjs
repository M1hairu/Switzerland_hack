#!/usr/bin/env node
// #291: fetch a disjoint page range of one rollup event into a page-cache file (IR630 / VPS split).
// Does not write the final inbox index. Merge caches with merge-inbox-pages.mjs, then board --coverage.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { rest } from "../src/lib.mjs";
import { fetchAllPages, mergePageCaches } from "../src/post-fetch.mjs";
import { postsFromTx, depositsFromTx, txHeight } from "../src/inbox-read.mjs";

const args = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const only = flag("--only");
const pages = flag("--pages"); // "151-265"
const cacheDir = flag("--cache");
const event = flag("--event") || "rdk_data_posted";
const conc = Number(flag("--concurrency") || 1);
const mergeWith = flag("--merge-with"); // optional second cache file to union into --cache after fetch
if (!only || !pages || !cacheDir) {
  console.error("usage: node scripts/fetch-inbox-shard.mjs --only <id|idHash> --pages FROM-TO --cache <dir> [--event rdk_data_posted|rdk_rollup_deposit] [--concurrency 1] [--merge-with <other.pages.json>]");
  process.exit(2);
}
const m = String(pages).match(/^(\d+)-(\d+)$/);
if (!m) throw new Error("--pages must be FROM-TO, e.g. 151-265");
const pageFrom = Number(m[1]), pageTo = Number(m[2]);
const idHash = (id) => createHash("sha256").update(id).digest("hex");

const list = await rest.get("/qorechain/rdk/v1/rollups").catch(() => null);
const arr = list?.rollups || list || [];
const hit = arr.find((r) => {
  const id = r.rollup_id || r.rollupId || r.id;
  return id === only || idHash(id) === String(only).toLowerCase();
});
if (!hit) throw new Error(`no active rollup matches ${only}`);
const rollupId = hit.rollup_id || hit.rollupId || hit.id;
const extract = event === "rdk_rollup_deposit" ? depositsFromTx : postsFromTx;
mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
const file = path.join(cacheDir, `${rollupId}-${event}.pages.json`);
const q = `${event}.rollup_id='${rollupId}'`;
const getPage = async (page, limit) => {
  const body = await rest.get(`/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(q)}&page=${page}&limit=${limit}&order_by=ORDER_BY_ASC`);
  const txs = (body.tx_responses ?? []).map((tx) => {
    const es = extract(tx, rollupId);
    return { hash: String(tx.txhash ?? tx.hash ?? ""), height: Number(txHeight(tx)), es };
  });
  return { txs, total: Number(body.total ?? 0) };
};
const t0 = Date.now();
console.log(`shard ${pageFrom}-${pageTo} ${event} → ${file}`);
const r = await fetchAllPages({
  getPage, concurrency: conc, pageFrom, pageTo, pageCache: { file },
  onProgress: (d, p) => { if (d % 5 === 0 || d === p) console.log(`  ${event}: ${d}/${p} in-range (${Math.round((Date.now() - t0) / 1000)}s)`); },
});
console.log(`done partial=${!!r.partial} have=${r.have ?? "full"} totalPages=${r.pages} ${Math.round((Date.now() - t0) / 1000)}s`);

if (mergeWith) {
  if (!existsSync(mergeWith)) throw new Error(`--merge-with missing: ${mergeWith}`);
  // re-read packed files from disk (fetchAllPages already wrote `file`)
  const a = JSON.parse(readFileSync(file, "utf8"));
  const b = JSON.parse(readFileSync(mergeWith, "utf8"));
  const merged = mergePageCaches(a, b);
  const out = path.join(cacheDir, path.basename(file).replace(/\.pages\.json$/, ".merged.pages.json"));
  writeFileSync(out, JSON.stringify(merged), { mode: 0o600 });
  console.log(`merged ${Object.keys(merged.pages).length} pages → ${out} complete=${merged.complete}`);
}
