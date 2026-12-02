import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyBatch, tallyCoverage, coverRollup, unreadableReason } from "../src/net-coverage.mjs";

const H = (c) => c.repeat(64);
const ok = { stateRoot: H("a"), replayedStateRoot: H("a"), dataHash: H("b"), replayedDataHash: H("b") };

test("a batch is reproduced only when the inbox range hash AND the state root both match", () => {
  assert.deepEqual(classifyBatch(ok), { state: "reproduced" });
  assert.equal(classifyBatch({ ...ok, replayedStateRoot: H("c") }).state, "divergent");
  assert.equal(classifyBatch({ ...ok, replayedDataHash: H("c") }).state, "divergent");
  assert.equal(classifyBatch({ ...ok, withdrawalsOk: false }).state, "divergent");
  assert.equal(classifyBatch({ ...ok, stateRoot: H("A") }).state, "reproduced", "hex case does not matter");
});

test("missing data is unchecked with a reason, never reproduced", () => {
  for (const k of ["stateRoot", "replayedStateRoot", "dataHash", "replayedDataHash"]) {
    const r = classifyBatch({ ...ok, [k]: undefined });
    assert.equal(r.state, "unchecked", k);
    assert.match(r.reason, /missing/);
  }
});

test("totals reconcile and every unchecked range carries a reason", () => {
  const t = tallyCoverage({
    at: "2026-12-02T10:00:00.000Z", height: 123,
    rollups: [
      { rollup: "r1", batches: [0, 1, 2, 3].map((index) => ({ index, state: "reproduced" })) },
      { rollup: "r2", batches: [
        { index: 0, state: "reproduced" }, { index: 1, state: "divergent" },
        { index: 2, state: "unchecked", reason: "RPC failure" }, { index: 3, state: "unchecked", reason: "RPC failure" },
        { index: 5, state: "unchecked", reason: "history pruned" },
      ] },
      { rollup: "r3", batches: [], reason: "not based (zk/private)" },
    ],
  });
  assert.equal(t.total, 9);
  assert.equal(t.reproduced, 5);
  assert.equal(t.divergent, 1);
  assert.equal(t.unchecked, 3);
  assert.equal(t.reproduced + t.divergent + t.unchecked, t.total);
  assert.equal(t.reconciled, true);
  assert.equal(t.rollupsListed, 3);
  assert.equal(t.rollupsCovered, 2);
  assert.equal(t.at, "2026-12-02T10:00:00.000Z");
  assert.equal(t.height, 123);
  const r2 = t.rollups.find((r) => r.rollup === "r2");
  assert.deepEqual(r2.ranges, [{ from: 2, to: 3, reason: "RPC failure" }, { from: 5, to: 5, reason: "history pruned" }]);
  assert.deepEqual(t.rollups.find((r) => r.rollup === "r3").unreadable, "not based (zk/private)");
  assert.deepEqual(t.reasons, { "RPC failure": 2, "history pruned": 1 });
});

test("an unchecked batch without a reason, or an unknown state, is refused", () => {
  assert.throws(() => tallyCoverage({ rollups: [{ rollup: "x", batches: [{ index: 0, state: "unchecked" }] }] }), /reason/);
  assert.throws(() => tallyCoverage({ rollups: [{ rollup: "x", batches: [{ index: 0, state: "matched" }] }] }), /state/);
  assert.throws(() => tallyCoverage({ rollups: [{ rollup: "x", batches: [{ index: 0, state: "reproduced" }, { index: 0, state: "reproduced" }] }] }), /twice/);
});

test("unreadableReason names pruned history and RPC failure", () => {
  assert.match(unreadableReason(new Error("the chain no longer holds the accumulator at 3")), /pruned/);
  assert.match(unreadableReason(new Error("fetch failed")), /RPC failure/);
  assert.match(unreadableReason(new Error("HTTP 503 for /x/rollup-9")), /RPC failure/);
  assert.equal(unreadableReason(new Error("boom for rollup-9"), "rollup-9"), "replay error: boom for <rollup>");
});

// coverRollup with a fake replayer: no network
const batch = (i, extra = {}) => ({ batchIndex: i, submittedAt: 100 + i, status: "BATCH_STATUS_FINALIZED", ...extra });
const fakeRest = (inbox, list = []) => ({ getInbox: async () => inbox, listBatches: async () => list });
const verdict = (v, extra = {}) => ({ valid: v, commit: { dataHash: H("b"), replayedDataHash: H("b") }, honestRoot: H("a"), ...extra });

test("coverRollup: counts per batch from the replayer's verdicts and the commit check", async () => {
  const bs = [batch(0, { stateRoot: H("a"), dataHash: H("b") }), batch(1, { stateRoot: H("a"), dataHash: H("b") }), batch(2, { stateRoot: H("a"), dataHash: H("b") })];
  const rp = {
    batches: bs, verdicts: new Map([
      ["0@100", verdict(true)],
      ["1@101", verdict(true, { commit: { dataHash: H("b"), replayedDataHash: H("c") } })],
      ["2@102", verdict(false, { honestRoot: H("d") })],
    ]),
    sync: async () => {},
  };
  const r = await coverRollup({ rollupId: "r", executionVm: "qledger-v1" }, { rest: fakeRest({ sequencing: "based" }), newReplayer: () => rp });
  assert.deepEqual(r.batches.map((b) => b.state), ["reproduced", "divergent", "divergent"]);
});

test("coverRollup: a replay that throws midway leaves the rest unchecked with the reason", async () => {
  const bs = [0, 1, 2].map((i) => batch(i, { stateRoot: H("a"), dataHash: H("b") }));
  const rp = { batches: bs, verdicts: new Map([["0@100", verdict(true)]]), sync: async () => { throw new Error("fetch failed"); } };
  const r = await coverRollup({ rollupId: "r", executionVm: "qledger-v1" }, { rest: fakeRest({ sequencing: "based" }), newReplayer: () => rp });
  assert.deepEqual(r.batches.map((b) => b.state), ["reproduced", "unchecked", "unchecked"]);
  assert.match(r.batches[2].reason, /RPC failure/);
});

test("coverRollup: a valid verdict without commit data is unchecked, not reproduced", async () => {
  const bs = [batch(0, { stateRoot: H("a"), dataHash: H("b") })];
  const rp = { batches: bs, verdicts: new Map([["0@100", { valid: true }]]), sync: async () => {} };
  const r = await coverRollup({ rollupId: "r", executionVm: "qledger-v1" }, { rest: fakeRest({ sequencing: "based" }), newReplayer: () => rp });
  assert.equal(r.batches[0].state, "unchecked");
});

test("coverRollup: rejected batches are not counted; non qledger-v1 and not-based rollups are unchecked with a reason", async () => {
  const rp = { batches: [batch(0, { status: "BATCH_STATUS_REJECTED", stateRoot: H("a"), dataHash: H("b") })], verdicts: new Map(), sync: async () => {} };
  const rej = await coverRollup({ rollupId: "r", executionVm: "qledger-v1" }, { rest: fakeRest({ sequencing: "based" }), newReplayer: () => rp });
  assert.equal(rej.batches.length, 0);
  assert.equal(rej.rejected, 1);
  const evm = await coverRollup({ rollupId: "e", executionVm: "evm" }, { rest: fakeRest({ sequencing: "based" }, [batch(0), batch(1)]), newReplayer: () => { throw new Error("no"); } });
  assert.deepEqual(evm.batches.map((b) => [b.state, b.reason]), [["unchecked", "not qledger-v1 (evm)"], ["unchecked", "not qledger-v1 (evm)"]]);
  const zk = await coverRollup({ rollupId: "z", executionVm: "qledger-v1" }, { rest: fakeRest({ sequencing: "zk" }, [batch(0)]), newReplayer: () => { throw new Error("no"); } });
  assert.match(zk.batches[0].reason, /not based/);
  const down = await coverRollup({ rollupId: "d", executionVm: "qledger-v1" }, { rest: { getInbox: async () => { throw new Error("fetch failed"); } }, newReplayer: () => { throw new Error("no"); } });
  assert.equal(down.batches.length, 0);
  assert.match(down.reason, /RPC failure/);
});
