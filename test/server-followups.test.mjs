// #198: follow-ups of the #197 review. Offline, same recorded chain as server-truth.test.mjs.
//  - the "our replay agrees" verdict re-executes from genesis even on a shared host (sinceSeq > 0),
//    and the honest root it computes equals the root the finalized resubmission carries;
//  - chain history (batch_submitted / rdk_fraud_upheld tx bodies) is refetched only when the batch
//    listing changes, not on every 5 s refresh;
//  - public mode never calls loadAccount (a corrupt account file would throw if it did).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { load, fixtureFetch } from "./fixtures/web-verify/fetch-fixture.mjs";
import { cachedHistory, historySignature } from "../src/chain-history.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(path.join(tmpdir(), "bw-followups-"));
writeFileSync(path.join(dir, "state.json"), JSON.stringify({ sinceSeq: 2 }));
process.env.BERGWACHT_DIR = dir;
process.env.BERGWACHT_ROLLUP = "bergwacht-1";
const base = fixtureFetch(load(path.join(ROOT, "test/fixtures/dash-truth/chain.json.gz")));
const calls = [];
globalThis.fetch = async (url, init) => { calls.push(String(url)); return base(url, init); };

const { createApp } = await import("../src/server.mjs");
const { ROLES } = await import("../src/lib.mjs");
// A key file that cannot be parsed: hasAccount() is true, loadAccount() throws. Public mode must not care.
for (const r of ROLES) writeFileSync(path.join(dir, `${r}.json`), "{ not json");

let server;
const get = () => new Promise((resolve, reject) => http.get({ host: "127.0.0.1", port: server.address().port, path: "/api/overview" }, (res) => {
  let d = ""; res.on("data", (c) => (d += c)); res.on("end", () => resolve({ status: res.statusCode, d }));
}).on("error", reject));
before(async () => { server = await new Promise((r) => { const s = http.createServer(createApp({ publicMode: true })).listen(0, "127.0.0.1", () => r(s)); }); });
after(() => server?.close());
const history = () => calls.filter((u) => /batch_submitted|rdk_fraud_upheld/.test(decodeURIComponent(u)));

test("public mode never calls loadAccount; a rejected root's honest root is replayed from genesis (sinceSeq 2) and equals the finalized root", async () => {
  const res = await get();
  assert.equal(res.status, 200, res.d);
  const o = JSON.parse(res.d);
  assert.equal(o.sinceSeq, 2);
  const rej = o.batches.filter((b) => b.status === "rejected");
  assert.deepEqual(rej.map((b) => b.index), [1, 2, 5]);
  for (const r of rej) {
    const fin = o.batches.find((b) => b.index === r.index && b.status !== "rejected");
    assert.match(r.honestRoot, /^[0-9a-f]{64}$/);
    assert.equal(r.honestRoot, fin.root.toLowerCase(), `batch ${r.index}: honest root = finalized root`);
    assert.notEqual(r.honestRoot, r.root.toLowerCase());
    assert.deepEqual([r.verified, r.verifiedBy], [false, "replay"]);
  }
});

test("two refreshes with no new batch fetch the chain history once", async () => {
  const realNow = Date.now;
  const first = history().length;
  assert.ok(first > 0);
  try {
    Date.now = () => realNow() + 6000; // past the 5 s memo
    assert.equal((await get()).status, 200);
  } finally { Date.now = realNow; }
  assert.equal(history().length, first, "no upstream history call on the second refresh");
});

// a fake rest: the history is refetched exactly when the signature changes
test("cachedHistory: refetch only when the signature changes", async () => {
  let n = 0;
  const rest = { searchTxs: async () => { n++; return []; } };
  const h = cachedHistory(rest, "r-1");
  await h("a"); await h("a"); assert.equal(n, 2, "one fetch = two queries (submissions, fraud)");
  await h("b"); assert.equal(n, 4);
  await h("b"); assert.equal(n, 4);
  await h("a"); assert.equal(n, 6, "a changed signature never reuses an older answer");
});

test("a failed history fetch is not cached", async () => {
  let fail = true, n = 0;
  const rest = { searchTxs: async () => { n++; if (fail) throw new Error("down"); return []; } };
  const h = cachedHistory(rest, "r-1");
  await assert.rejects(h("a"));
  fail = false;
  await h("a");
  assert.ok(n >= 3);
  const before = n; await h("a"); assert.equal(n, before);
});

test("the caption says what unanchored means for both cases", () => {
  const html = readFileSync(path.join(ROOT, "web/index.html"), "utf8");
  assert.ok(!html.includes("unanchored: submitted by a non-creator"));
  // #239: plain sentences — anchored = the creator also signed the root with ML-DSA-87; the rest carry no anchor
  assert.match(html, /Anchored: the creator also signed the state root with ML-DSA-87/);
  assert.match(html, /Batches the watchtower submitted, and the wrong roots, carry no anchor/);
});

test("historySignature changes with a new batch, a status change, a resubmission and the inbox; not otherwise", () => {
  const b = [{ batchIndex: 0, submittedAt: 10, status: "finalized" }, { batchIndex: 1, submittedAt: 12, status: "submitted" }];
  const sig = historySignature(5, b);
  assert.equal(historySignature(5, b.map((x) => ({ ...x }))), sig);
  assert.notEqual(historySignature(6, b), sig);
  assert.notEqual(historySignature(5, [b[0], { ...b[1], status: "rejected" }]), sig);
  assert.notEqual(historySignature(5, [b[0], { ...b[1], submittedAt: 15 }]), sig);
  assert.notEqual(historySignature(5, [...b, { batchIndex: 2, submittedAt: 20, status: "submitted" }]), sig);
});
