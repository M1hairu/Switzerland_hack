// #291: a long qledger history is replayed within an RPC budget and an interrupted run resumes
// from a checkpoint that is validated against the (fake) chain. Offline, 5,000-batch fixture.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.BERGWACHT_DIR = mkdtempSync(path.join(tmpdir(), "bw-resume-"));
const { Replayer } = await import("../src/watchtower.mjs");
const { coverRollup, tallyCoverage } = await import("../src/net-coverage.mjs");
const { CHAIN } = await import("../src/lib.mjs");
const {
  qledgerKeypairFromSeed, encodeQledgerDeposit, qledgerAccumulate, inboxRangeHash, EMPTY_INBOX_ACC, executeQledger, QledgerLedger, bytesToHex,
} = await import("@qorechain/rdk");

const ID = "resume-fixture";
const env = { chainId: CHAIN, rollupId: ID };
const N = Number(process.env.FIX_N ?? 5000);
const keys = Array.from({ length: 2 }, (_, i) => qledgerKeypairFromSeed(new Uint8Array(32).fill(i + 1)));

/** A synthetic qledger history: batch i consumes one deposit; roots are computed by the real executor. */
function makeChain(n = N) {
  const entries = [], accs = [EMPTY_INBOX_ACC], batches = [];
  const ledger = new QledgerLedger();
  for (let i = 0; i < n; i++) {
    const e = { poster: "deposit:qor1op", payload: encodeQledgerDeposit(keys[i % keys.length].accountId, 1000 + i), height: BigInt(i + 1) };
    entries.push(e);
    accs.push(qledgerAccumulate({ ...env, from: BigInt(i), accFrom: accs[i], entries: [e] }));
    const r = executeQledger(env, ledger, [e]);
    batches.push({
      batchIndex: i, submittedAt: 1000 + i, status: "BATCH_STATUS_FINALIZED", inboxStart: i, inboxEnd: i + 1,
      stateRoot: bytesToHex(r.stateRoot), withdrawalsRoot: bytesToHex(r.withdrawalsRoot),
      dataHash: bytesToHex(inboxRangeHash({ ...env, from: BigInt(i), to: BigInt(i + 1), accFrom: accs[i], accTo: accs[i + 1] })),
    });
  }
  return { entries, accs, batches };
}
const chain = makeChain();

function source(c, { failAfter = Infinity, stats = { calls: 0, inflight: 0, max: 0 } } = {}) {
  const wrap = async (f) => {
    if (++stats.calls > failAfter) throw new Error("fetch failed: connection reset");
    stats.max = Math.max(stats.max, ++stats.inflight);
    try { await new Promise((r) => setImmediate(r)); return f(); } finally { stats.inflight--; }
  };
  return {
    stats,
    entries: (_id, b) => wrap(() => c.entries.slice(b.inboxStart, b.inboxEnd)),
    accAt: (_id, seq) => wrap(() => c.accs[Number(seq)]),
  };
}
const cover = (c, opts) => {
  const rp = new Replayer(ID, { resume: false, commitCheck: true, prepareProofs: false, listBatches: async () => c.batches.map((b) => ({ ...b })), ...opts });
  return coverRollup({ rollupId: ID, executionVm: "qledger-v1" }, { rest: { getInbox: async () => ({ sequencing: "based" }), listBatches: async () => c.batches }, newReplayer: () => rp }).then((out) => ({ out, rp }));
};
const roots = (rp) => [...rp.verdicts].map(([k, v]) => `${k}:${v.honestRoot}:${v.commit?.replayedDataHash}`).join("|");
const counts = (out) => tallyCoverage({ rollups: [out] });
const tmp = () => path.join(mkdtempSync(path.join(tmpdir(), "bw-cp-")), "cp.json");

test("fixture: an uninterrupted run reproduces all 5,000 batches", async () => {
  const { out } = await cover(chain, { source: source(chain), concurrency: 8 });
  const t = counts(out);
  assert.equal(t.total, N); assert.equal(t.reproduced, N); assert.equal(t.unchecked, 0);
});

test("interrupted midway, resumed: same counts and roots as one uninterrupted run; only the rest is fetched", async () => {
  const whole = await cover(chain, { source: source(chain), concurrency: 8 });
  const file = tmp();
  const first = await cover(chain, { source: source(chain, { failAfter: 5000 }), checkpoint: { file, every: 500 }, concurrency: 4 });
  const mid = counts(first.out);
  assert.ok(mid.reproduced > 1000 && mid.reproduced < N, `interrupted midway (${mid.reproduced})`);
  assert.ok(mid.unchecked > 0 && mid.reproduced + mid.unchecked === N, "unfinished work is unchecked, never reproduced");
  assert.match(Object.keys(mid.reasons)[0], /RPC failure/);
  assert.ok(existsSync(file));
  const src = source(chain);
  const second = await cover(chain, { source: src, checkpoint: { file, every: 500 }, concurrency: 4 });
  assert.deepEqual(counts(second.out).reproduced, N);
  assert.equal(counts(second.out).unchecked, 0);
  assert.equal(roots(second.rp), roots(whole.rp));
  assert.ok(src.stats.calls < 2 * (N - mid.reproduced) + 200, `resume fetched only the rest (${src.stats.calls} calls)`);
});

test("RPC concurrency stays within the bound", async () => {
  const src = source(chain);
  await cover(chain, { source: src, concurrency: 3 });
  assert.ok(src.stats.max <= 2 * 3, `max in flight ${src.stats.max}`);
  assert.ok(src.stats.max > 1, "requests do overlap");
});

test("a checkpoint the chain no longer agrees with restarts from the last verified position", async () => {
  const file = tmp();
  await cover(chain, { source: source(chain, { failAfter: 6000 }), checkpoint: { file, every: 500 }, concurrency: 4 });
  // the chain now commits a different inbox range hash for batch 2700 (reorg / replaced batch)
  const forked = { ...chain, batches: chain.batches.map((b) => (b.batchIndex === 2700 ? { ...b, dataHash: "ab".repeat(32) } : b)) };
  const src = source(forked);
  const { out } = await cover(forked, { source: src, checkpoint: { file, every: 500 }, concurrency: 4 });
  const t = counts(out);
  assert.equal(t.divergent, 1, "the forked batch is divergent");
  assert.equal(t.reproduced, N - 1);
  assert.ok(src.stats.calls >= 2 * (N - 2700), "re-fetched from before the fork, not from the stale checkpoint tip");
  assert.ok(src.stats.calls < 2 * N, `but did not restart from genesis (${src.stats.calls} calls)`);
});

test("a run past its deadline stops, checkpoints, and reports the rest as unchecked with the reason", async () => {
  const file = tmp();
  const { out } = await cover(chain, { source: source(chain), checkpoint: { file, every: 500 }, deadline: Date.now() - 1 });
  const t = counts(out);
  assert.equal(t.reproduced, 0);
  assert.equal(t.unchecked, N);
  assert.match(Object.keys(t.reasons)[0], /budget/);
});
