import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchAllPages, assertContiguous } from "../src/post-fetch.mjs";

const mk = (n, { failFirst = 0, dup = false } = {}) => {
  const txs = Array.from({ length: n }, (_, i) => ({ hash: `H${i}`, i }));
  const calls = new Map();
  let live = 0, peak = 0;
  const getPage = async (page, limit) => {
    live++; peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, 2));
    live--;
    const c = (calls.get(page) ?? 0) + 1; calls.set(page, c);
    if (page > 1 && c <= failFirst) throw new Error("HTTP 503");
    let slice = txs.slice((page - 1) * limit, page * limit);
    if (dup && page === 2) slice = [...slice, txs[0]];
    return { txs: slice, total: n };
  };
  return { getPage, calls, peak: () => peak };
};
const opts = { limit: 10, concurrency: 4, backoffMs: 0 };

test("every page is fetched once, concurrently, bounded; result is complete", async () => {
  const m = mk(95);
  const r = await fetchAllPages({ getPage: m.getPage, ...opts });
  assert.equal(r.txs.length, 95);
  assert.equal(r.total, 95);
  assert.ok(m.peak() > 1 && m.peak() <= 4, `peak ${m.peak()}`);
});

test("a failing page is retried with backoff until it succeeds", async () => {
  const m = mk(50, { failFirst: 2 });
  const r = await fetchAllPages({ getPage: m.getPage, ...opts, retries: 3 });
  assert.equal(r.txs.length, 50);
  assert.equal(m.calls.get(3), 3);
});

test("a page that keeps failing fails the whole fetch (never a partial result)", async () => {
  const m = mk(50, { failFirst: 99 });
  await assert.rejects(fetchAllPages({ getPage: m.getPage, ...opts, retries: 2 }), /HTTP 503/);
});

test("duplicate txs are deduped by hash", async () => {
  const m = mk(30, { dup: true });
  const r = await fetchAllPages({ getPage: m.getPage, ...opts });
  assert.equal(r.txs.length, 30);
});

test("fewer txs than the chain's count_total is refused", async () => {
  const m = mk(30);
  const short = async (p, l) => { const x = await m.getPage(p, l); return p === 2 ? { ...x, txs: x.txs.slice(1) } : x; };
  await assert.rejects(fetchAllPages({ getPage: short, ...opts }), /incomplete: 29 of 30/);
});

test("assertContiguous: 1..head with no gap or duplicate", () => {
  assertContiguous([3, 1, 2, 4], 4);
  assert.throws(() => assertContiguous([1, 2, 4], 4), /missing/);
  assert.throws(() => assertContiguous([1, 2, 3], 4), /missing/);
  assert.throws(() => assertContiguous([2, 3, 4], 4), /missing inbox sequence 1/);
  assert.throws(() => assertContiguous([1, 2, 3, 4, 5], 4), /beyond/);
  assert.throws(() => assertContiguous([1, 2, 2, 3], 3), /duplicate/);
});

import { mergeCoverage, checkCoverage } from "../src/net-coverage.mjs";
test("mergeCoverage replaces one rollup's row by idHash and the totals still reconcile", () => {
  const row = (rollup, idHash, total, reproduced, unchecked, reason) => ({ rollup, idHash, total, reproduced, divergent: 0, unchecked, ranges: unchecked ? [{ from: reproduced, to: total - 1, reason }] : [] });
  const prev = { at: "t0", height: 1, rollups: [row("net-01", "aa", 4, 4, 0), row("net-02", "bb", 10, 0, 10, "budget")], total: 14, reproduced: 4, divergent: 0, unchecked: 10, reasons: { budget: 10 }, rollupsCovered: 1, rollupsListed: 2, scope: "s" };
  const m = mergeCoverage(prev, [row("net-01", "bb", 10, 9, 1, "tail")], { at: "t1", height: 2 });
  assert.equal(m.rollups[1].rollup, "net-02");
  assert.deepEqual([m.total, m.reproduced, m.unchecked, m.rollupsCovered, m.at, m.height], [14, 13, 1, 2, "t1", 2]);
  assert.deepEqual(m.reasons, { tail: 1 });
  assert.equal(m.reconciled, true);
  assert.deepEqual(checkCoverage(m), []);
  assert.throws(() => mergeCoverage(prev, [row("x", "zz", 1, 1, 0)], { at: "t", height: 3 }), /not in the previous/);
});

import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

test("#291: interrupted page fetch resumes from disk and only re-reads the rest", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bw-pages-"));
  const cache = { file: path.join(dir, "pages.json") };
  // Slow pages so a short deadline stops mid-scan; concurrency 1 keeps the partial deterministic.
  const slow = (n) => {
    const base = mk(n);
    const getPage = async (page, limit) => {
      await new Promise((r) => setTimeout(r, 25));
      return base.getPage(page, limit);
    };
    return { getPage, calls: base.calls };
  };
  const m = slow(95);
  await assert.rejects(
    fetchAllPages({ getPage: m.getPage, limit: 10, concurrency: 1, backoffMs: 0, pageCache: cache, deadline: Date.now() + 70 }),
    /budget|deadline|unfinished/i,
  );
  assert.ok(existsSync(cache.file), "partial page cache must be on disk");
  const partial = JSON.parse(readFileSync(cache.file, "utf8"));
  const cached = Object.keys(partial.pages).length;
  assert.ok(cached >= 1 && cached < 10, `cached ${cached} pages`);

  const m2 = slow(95);
  const r = await fetchAllPages({ getPage: m2.getPage, limit: 10, concurrency: 1, backoffMs: 0, pageCache: cache });
  assert.equal(r.txs.length, 95);
  assert.ok([...m2.calls.keys()].length < 10, `resume fetched ${[...m2.calls.keys()].length} pages`);
  const m3 = slow(95);
  await fetchAllPages({ getPage: m3.getPage, limit: 10, concurrency: 1, backoffMs: 0, pageCache: cache });
  assert.equal([...m3.calls.keys()].length, 0, "complete cache: no RPC");
});

import { mergePageCaches, fetchAllPages as fetchPages } from "../src/post-fetch.mjs";

test("#291: pageFrom-pageTo only fills that range; mergePageCaches unions", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bw-shard-"));
  const cache = { file: path.join(dir, "p.json") };
  const m = mk(95);
  await fetchAllPages({ getPage: m.getPage, limit: 10, concurrency: 2, backoffMs: 0, pageCache: cache, pageFrom: 1, pageTo: 4 });
  const partial = JSON.parse(readFileSync(cache.file, "utf8"));
  assert.deepEqual(Object.keys(partial.pages).map(Number).sort((a,b)=>a-b), [1,2,3,4]);
  const m2 = mk(95);
  const cacheB = { file: path.join(dir, "b.json") };
  await fetchAllPages({ getPage: m2.getPage, limit: 10, concurrency: 2, backoffMs: 0, pageCache: cacheB, pageFrom: 5, pageTo: 10 });
  const b = JSON.parse(readFileSync(cacheB.file, "utf8"));
  // page 1 is always fetched to learn total
  const merged = mergePageCaches(partial, b);
  assert.equal(merged.complete, true);
  assert.equal(Object.keys(merged.pages).length, 10);
});
