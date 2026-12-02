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
  assert.throws(() => assertContiguous([1, 2, 3, 4, 5], 4), /beyond/);
  assert.throws(() => assertContiguous([1, 2, 2, 3], 3), /duplicate/);
});
