// #187: the public dashboard says what the chain says. Offline: every QoreChain answer comes from
// test/fixtures/dash-truth/chain.json.gz, recorded from bergwacht-1 (test/fixtures/dash-truth/record.mjs).
//
// The numbers asserted here are the ones README and evidence/ONCHAIN.md state: three wrong roots
// rejected (batches 1, 2, 5, each later resubmitted under the same index), escrow = the chain's
// deposit_pool (8.45 QOR, not the 9,900 QOR stake-side pool), batches 3, 4, 6, 7 submitted by the
// watcher without an anchor (THREAT_MODEL T18), the log seeded from the chain's rdk_fraud_upheld events.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { load, fixtureFetch } from "./fixtures/web-verify/fetch-fixture.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(path.join(tmpdir(), "bw-truth-"));
// A stale replay snapshot from an earlier process, claiming everything up to batch 7 is final with an
// empty ledger. The public server must re-execute instead of trusting it ("replay", not "snapshot").
writeFileSync(path.join(dir, "replay-bergwacht-1.json"), JSON.stringify({ batchIndex: 7, lastSubmittedAt: 11111589, inboxEnd: 29, ledger: [], links: [], withdrawals: {}, ourBatches: [] }));
process.env.BERGWACHT_DIR = dir;
process.env.BERGWACHT_ROLLUP = "bergwacht-1";
globalThis.fetch = fixtureFetch(load(path.join(ROOT, "test/fixtures/dash-truth/chain.json.gz")));

const { createApp } = await import("../src/server.mjs");
const { parseSubmissions, parseRejections, batchCounts, historyLines } = await import("../src/chain-history.mjs");

const OPERATOR = "qor1mluuy0te6j5fg56p4tfg4s645jczemqn7laxrx";
const WATCHER = "qor1ydnclwx5e88lsetuxfvku9ttejhxpys5h85h3x";

let server, o;
before(async () => {
  server = await new Promise((r) => { const s = http.createServer(createApp({ publicMode: true })).listen(0, "127.0.0.1", () => r(s)); });
  const body = await new Promise((resolve, reject) => http.get({ host: "127.0.0.1", port: server.address().port, path: "/api/overview" }, (res) => {
    let d = ""; res.on("data", (c) => (d += c)); res.on("end", () => resolve({ status: res.statusCode, d }));
  }).on("error", reject));
  assert.equal(body.status, 200, body.d);
  o = JSON.parse(body.d);
});
after(() => server?.close());

const live = () => o.batches.filter((b) => b.status !== "rejected");
const rejected = () => o.batches.filter((b) => b.status === "rejected");

test("counts: 8 final, 0 pending, 3 rejected; the rejected batches are rows of their own", () => {
  assert.deepEqual(o.counts, { final: 8, pending: 0, rejected: 3 });
  assert.deepEqual(rejected().map((b) => [b.index, b.submittedAt]), [[1, 11106569], [2, 11108241], [5, 11110164]]);
  assert.deepEqual(live().map((b) => b.index), [0, 1, 2, 3, 4, 5, 6, 7]);
  // the table is in submission order: each rejected root sits right before its resubmission
  const at = o.batches.map((b) => b.submittedAt);
  assert.deepEqual(at, [...at].sort((x, y) => x - y));
});

test("escrow is the chain's deposit_pool (8.45 QOR); the stake-side pool is shown apart", () => {
  assert.equal(o.rollup.escrow, "8450000");
  assert.equal(o.rollup.stakePool, "9900000000");
});

test("anchors: batches 0, 1, 2, 5 anchored with ML-DSA-87; 3, 4, 6, 7 (watcher) and the rejected roots unanchored", () => {
  const byIdx = Object.fromEntries(live().map((b) => [b.index, b]));
  for (const i of [0, 1, 2, 5]) { assert.equal(byIdx[i].anchored, true, `batch ${i}`); assert.equal(byIdx[i].submitter, OPERATOR); }
  for (const i of [3, 4, 6, 7]) { assert.equal(byIdx[i].anchored, false, `batch ${i}`); assert.equal(byIdx[i].submitter, WATCHER); }
  for (const b of rejected()) assert.equal(b.anchored, false);
});

test("✓ marks come from this process's re-execution, never from the stale snapshot", () => {
  for (const b of live()) assert.deepEqual([b.index, b.verified, b.verifiedBy], [b.index, true, "replay"]);
  for (const b of rejected()) assert.deepEqual([b.index, b.verified, b.verifiedBy], [b.index, false, "replay"], "our replay agrees the rejected root is wrong");
});

test("L2 balances come from the replayed ledger, with account ids, without keys", () => {
  assert.ok(o.accounts.length >= 2, JSON.stringify(o.accounts));
  for (const a of o.accounts) {
    assert.match(a.id, /^[0-9a-f]{64}$/);
    assert.match(a.balance, /^\d+$/);
    assert.equal(a.owner, null, "public mode names no owner");
  }
  const total = o.accounts.reduce((s, a) => s + BigInt(a.balance), 0n);
  assert.ok(total > 0n && total <= BigInt(o.rollup.escrow), `balances ${total} within escrow`);
  assert.ok(!o.accounts.some((a) => /^0{56}/.test(a.id) && a.id.endsWith("ff")), "no withdrawal counter account");
});

test("parties: only what the chain says (operator = creator, watcher = the other submitter)", () => {
  assert.deepEqual(o.parties.map((p) => [p.role, p.address]), [["operator", OPERATOR], ["watcher", WATCHER]]);
  assert.deepEqual(o.parties[1].batches, [3, 4, 6, 7]);
  for (const p of o.parties) assert.ok(!p.kem || p.kem.matchesLocal === null);
});

test("an empty local log is seeded from the chain's fraud events: index, blocks after submission, challenger, our verdict", () => {
  const ev = o.events.filter((e) => e.kind === "fraud-upheld").map((e) => [e.index, e.height - e.submittedAt, e.challenger.slice(0, 8), e.challenger.slice(-8), e.ours]);
  assert.deepEqual(ev.sort((a, b) => a[0] - b[0]), [
    [1, 2, "qor1ua2d", "7qczvdj5", "agree"],
    [2, 1, "qor1raty", "gmpu79vw", "agree"],
    [5, 1, "qor1v5np", "hyzv8fwp", "agree"],
  ]);
});

// ------------------------------------------------------------------ the page's wording
const html = readFileSync(path.join(ROOT, "web/index.html"), "utf8");
const fm = html.match(/\/\* log-formatter:start \*\/([\s\S]*?)\/\* log-formatter:end \*\//);
const { evText } = vm.runInNewContext(`${fm[1]}; ({ evText })`, {});
const text = (e) => evText(e).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

test("the fraud log line credits the challenger and says only that our replay reached the same verdict", () => {
  const s = text({ t: "2026-12-01T20:17:16Z", kind: "fraud-upheld", rollup: "bergwacht-1", index: 1, submittedAt: 11106569, height: 11106571, challenger: "qor1ua2dl0nuf3qxr5yfhr3x9ah5cdh9vw7qczvdj5", hash: "3F0EBF0B127CC399A740B61927BACE09B50CFEDFDEDE2A58999A5F145B5A98C9", ours: "agree" });
  assert.match(s, /Batch 1/);
  assert.match(s, /2 blocks after it was submitted/);
  assert.match(s, /qor1ua2d/);
  assert.match(s, /Our replay agrees\./);
  assert.doesNotMatch(s, /our watchtower (proved|challenged)|we proved/i);
});

test("the page no longer claims every root is anchored, nor counts from the status of the listed batches", () => {
  assert.ok(!html.includes("state roots anchored with ML-DSA-87"), "no blanket anchor caption");
  assert.ok(html.includes("o.counts"), "batch counts come from the server");
  assert.match(html, /stake-side pool/i, "the stake pool is labelled apart from the escrow");
});

// ------------------------------------------------------------------ pure parsing (mutation targets)
const attrs = (o) => Object.entries(o).map(([key, value]) => ({ key, value: String(value) }));
const submitTx = ({ height, index, sequencer = OPERATOR, anchored = true, start = 0, end = 2, rollup = "r-1" }) => ({
  height: String(height), txhash: `H${height}`, timestamp: "2026-12-01T20:00:00Z",
  tx: { body: { messages: [{ "@type": "/qorechain.rdk.v1.MsgSubmitBatch", sequencer, rollup_id: rollup, batch_index: String(index), state_root: Buffer.alloc(32, index).toString("base64"), tx_count: String(end - start) }] } },
  events: [
    { type: "rdk_inbox_consumed", attributes: attrs({ rollup_id: rollup, batch_index: index, inbox_start: start, inbox_end: end }) },
    ...(anchored ? [{ type: "state_anchored", attributes: attrs({ layer_id: rollup, layer_height: index, main_chain_height: height, pqc_verified: true }) }] : []),
    { type: "batch_submitted", attributes: attrs({ rollup_id: rollup, batch_index: index }) },
  ],
});
const fraudTx = ({ height, index, challenger = "qor1chal", rollup = "r-1", reward = true }) => ({
  height: String(height), txhash: `F${height}`, timestamp: "2026-12-01T20:01:00Z",
  events: [{ type: "rdk_fraud_upheld", attributes: attrs({ rollup_id: rollup, batch_index: index, submitter: OPERATOR, challenger, slashed: "1000000000uqor", ...(reward ? { challenger_reward: "500000000uqor", burned: "400000000uqor" } : {}) }) }],
});

test("parseSubmissions: sequencer, anchor (same layer, height and index only), inbox range, root as hex", () => {
  const s = parseSubmissions([
    submitTx({ height: 100, index: 0 }),
    submitTx({ height: 110, index: 1, sequencer: WATCHER, anchored: false, start: 2, end: 5 }),
    { ...submitTx({ height: 120, index: 2 }), events: submitTx({ height: 120, index: 2 }).events.map((e) => (e.type === "state_anchored" ? { ...e, attributes: attrs({ layer_id: "other", layer_height: 2, main_chain_height: 120 }) } : e)) },
    submitTx({ height: 130, index: 3, rollup: "elsewhere" }),
    { ...submitTx({ height: 140, index: 4 }), events: submitTx({ height: 140, index: 4 }).events.map((e) => (e.type === "state_anchored" ? { ...e, attributes: attrs({ layer_id: "r-1", layer_height: 4, main_chain_height: 139 }) } : e)) },
  ], "r-1");
  assert.deepEqual(s.map((x) => [x.index, x.submittedAt, x.sequencer, x.anchored, x.inboxStart, x.inboxEnd]), [
    [0, 100, OPERATOR, true, 0, 2], [1, 110, WATCHER, false, 2, 5], [2, 120, OPERATOR, false, 0, 2], [4, 140, OPERATOR, false, 0, 2],
  ]);
  assert.equal(s[1].stateRoot, "01".repeat(32));
});

test("parseRejections: matched to the latest earlier submission of that index, never to the resubmission", () => {
  const subs = parseSubmissions([submitTx({ height: 100, index: 1 }), submitTx({ height: 104, index: 1 }), submitTx({ height: 200, index: 1 })], "r-1");
  const r = parseRejections([fraudTx({ height: 106, index: 1 }), fraudTx({ height: 300, index: 9 }), fraudTx({ height: 107, index: 1, rollup: "elsewhere" })], subs, "r-1");
  assert.equal(r.length, 2);
  assert.deepEqual([r[0].index, r[0].submittedAt, r[0].height, r[0].blocksAfter, r[0].challenger], [1, 104, 106, 2, "qor1chal"]);
  assert.equal(r[1].submittedAt, null, "no submission found: no invented distance");
  assert.equal(r[1].blocksAfter, null);
});

test("batchCounts: final, pending and rejected by status", () => {
  const rows = ["finalized", "BATCH_STATUS_FINALIZED", "submitted", "challenged", "rejected", "BATCH_STATUS_REJECTED"].map((status) => ({ status }));
  assert.deepEqual(batchCounts(rows), { final: 2, pending: 2, rejected: 2 });
});

test("parseSubmissions (#217): a MsgSubmitBatch wrapped in authz MsgExec is still read (sequencer, root)", () => {
  const plain = submitTx({ height: 150, index: 8, start: 29, end: 31 });
  const inner = plain.tx.body.messages[0];
  // the challenge comes FIRST here, so only the type check keeps it from being read as the submission
  const wrapped = { ...plain, tx: { body: { messages: [
    { "@type": "/qorechain.rdk.v1.MsgChallengeBatch", challenger: WATCHER, rollup_id: "r-1", batch_index: "8" },
    { "@type": "/cosmos.authz.v1beta1.MsgExec", grantee: WATCHER, msgs: [inner] },
  ] } } };
  const [s] = parseSubmissions([wrapped], "r-1");
  assert.equal(s.sequencer, OPERATOR);
  assert.equal(s.stateRoot, "08".repeat(32));
  assert.deepEqual([s.inboxStart, s.inboxEnd, s.posts], [29, 31, 2]);
});

test("parseRejections (#264): the challenger's reward and the burn as Diana attributes them, and the delay in seconds", () => {
  const sub = submitTx({ height: 100, index: 1 });
  sub.timestamp = "2026-12-01T20:00:56Z";
  const subs = parseSubmissions([sub], "r-1");
  const [r, none] = parseRejections([fraudTx({ height: 102, index: 1 }), fraudTx({ height: 103, index: 1, reward: false })], subs, "r-1");
  assert.equal(r.reward, "500000000uqor");
  assert.equal(r.burned, "400000000uqor");
  assert.equal(r.secondsAfter, 4);
  assert.equal(none.reward, null, "an event without the attribute: no reward made up");
  assert.equal(none.burned, null);
  const [orphan] = parseRejections([fraudTx({ height: 300, index: 9 })], subs, "r-1");
  assert.equal(orphan.secondsAfter, null);
});

test("historyLines (#263/#264): who submitted, anchored or not, the inbox range, and each rejection with challenger, reward, burn and delay", () => {
  const subs = parseSubmissions([
    submitTx({ height: 100, index: 0 }),
    submitTx({ height: 110, index: 1, sequencer: WATCHER, anchored: false, start: 2, end: 5 }),
    submitTx({ height: 120, index: 2 }),
  ], "r-1");
  const rej = parseRejections([fraudTx({ height: 122, index: 2, challenger: WATCHER })], subs, "r-1");
  const lines = historyLines({ submissions: subs, rejections: rej }, { watcher: WATCHER, operator: OPERATOR });
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^batch 0 .*block 100 .*submitter operator .*anchored .*inbox 0→2 .*tx H100/);
  assert.match(lines[1], /^batch 1 .*block 110 .*submitter watcher .*unanchored .*inbox 2→5 .*tx H110/);
  assert.match(lines[2], /^batch 2 .*block 120 .*submitter operator .*\banchored\b/);
  assert.doesNotMatch(lines[2], /unanchored/);
  assert.match(lines[3], /^batch 2 REJECTED .*block 122 .*2 blocks .*challenger watcher .*reward 500000000uqor .*burned 400000000uqor .*slashed 1000000000uqor .*tx F122/);
  // someone we do not know is named by address, never relabelled
  const other = historyLines({ submissions: [], rejections: parseRejections([fraudTx({ height: 5, index: 3, challenger: "qor1stranger" })], [], "r-1") }, { watcher: WATCHER, operator: OPERATOR });
  assert.match(other[0], /challenger qor1stranger/);
  assert.doesNotMatch(other[0], /challenger (watcher|operator)/);
});
