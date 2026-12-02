import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { classifyBatch, tallyCoverage, coverRollup, unreadableReason, checkCoverage } from "../src/net-coverage.mjs";

const H = (c) => c.repeat(64);
const ok = { stateRoot: H("a"), replayedStateRoot: H("a"), dataHash: H("b"), replayedDataHash: H("b") };

test("a batch is reproduced only when the inbox range hash AND the state root both match", () => {
  assert.deepEqual(classifyBatch(ok), { state: "reproduced" });
  assert.equal(classifyBatch({ ...ok, replayedStateRoot: H("c") }).state, "divergent");
  assert.equal(classifyBatch({ ...ok, replayedDataHash: H("c") }).state, "divergent");
  assert.equal(classifyBatch({ ...ok, withdrawalsOk: false }).state, "divergent");
  assert.equal(classifyBatch({ ...ok, withdrawalsOk: false }).state, "divergent", "state root matches, withdrawals root does not");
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
        { index: 7, state: "unchecked", reason: "history pruned" },
      ] },
      { rollup: "r3", batches: [], reason: "not based (zk/private)" },
    ],
  });
  assert.equal(t.total, 10);
  assert.equal(t.reproduced, 5);
  assert.equal(t.divergent, 1);
  assert.equal(t.unchecked, 4);
  assert.equal(t.reproduced + t.divergent + t.unchecked, t.total);
  assert.equal(t.reconciled, true);
  assert.equal(t.rollupsListed, 3);
  assert.equal(t.rollupsCovered, 2);
  assert.equal(t.at, "2026-12-02T10:00:00.000Z");
  assert.equal(t.height, 123);
  const r2 = t.rollups.find((r) => r.rollup === "r2");
  assert.deepEqual(r2.ranges, [{ from: 2, to: 3, reason: "RPC failure" }, { from: 5, to: 5, reason: "history pruned" }, { from: 7, to: 7, reason: "history pruned" }]);
  assert.deepEqual(t.rollups.find((r) => r.rollup === "r3").unreadable, "not based (zk/private)");
  assert.deepEqual(t.reasons, { "RPC failure": 2, "history pruned": 2 });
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

test("checkCoverage re-adds a saved tally and refuses any that does not reconcile", () => {
  const good = tallyCoverage({ at: "t", height: 1, rollups: [
    { rollup: "r1", batches: [{ index: 0, state: "reproduced" }, { index: 1, state: "unchecked", reason: "x" }, { index: 2, state: "divergent" }] },
    { rollup: "r2", batches: [{ index: 0, state: "reproduced" }] },
  ] });
  assert.deepEqual(checkCoverage(good), []);
  const bump = (f) => { const c = structuredClone(good); f(c); return checkCoverage(c); };
  assert.ok(bump((c) => { c.reproduced++; }).length, "total vs parts");
  assert.ok(bump((c) => { c.total++; c.reproduced++; }).length, "totals vs rollups");
  assert.ok(bump((c) => { c.rollups[0].ranges = []; }).length, "unchecked batches without a range");
  assert.ok(bump((c) => { delete c.rollups[0].ranges[0].reason; }).length, "range without reason");
  assert.ok(bump((c) => { c.reasons = {}; }).length, "reason counts");
});

test("the committed evidence/net-coverage.json reconciles", { skip: !existsSync(new URL("../evidence/net-coverage.json", import.meta.url)) }, () => {
  const doc = JSON.parse(readFileSync(new URL("../evidence/net-coverage.json", import.meta.url), "utf8"));
  assert.deepEqual(checkCoverage(doc), []);
  assert.ok(doc.at && doc.height > 0 && doc.command);
  assert.ok(!JSON.stringify(doc).match(/"rollup":\s*"(?!net-\d+|bergwacht-|setoff-1)/), "other teams' ids stay anonymised");
  const text = readFileSync(new URL("../evidence/net-coverage.md", import.meta.url), "utf8") + (doc.runNote ?? "") + (doc.command ?? "");
  assert.ok(!/sealed-scouts|\bnet-\d+-/i.test(text) && !/[a-z]+-scouts-\d/.test(text), "no other team's rollup id in the md or the run note");
});

// #329: the run note gives the same reason for net-16's unchecked batches as the JSON does.
test("evidence/net-coverage.md states the JSON's reason for net-16's unchecked batches", () => {
  const doc = JSON.parse(readFileSync(new URL("../evidence/net-coverage.json", import.meta.url), "utf8"));
  const md = readFileSync(new URL("../evidence/net-coverage.md", import.meta.url), "utf8");
  const n16 = doc.rollups.find((r) => r.rollup === "net-16");
  assert.ok(n16, "net-16 row");
  const reasons = [...new Set((n16.ranges ?? []).map((g) => g.reason))];
  assert.ok(reasons.length, "net-16 has unchecked ranges with a reason");
  const note = (md.match(/^Run note:.*$/m) ?? [""])[0];
  for (const why of reasons) assert.ok(note.includes(why.split(":")[0]), `run note says "${why.split(":")[0]}"`);
  if (reasons.every((w) => /pruned/.test(w))) assert.doesNotMatch(note, /did not finish/, "not 'did not finish' when the node pruned it");
});
