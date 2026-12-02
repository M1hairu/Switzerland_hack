import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { compareBoard, formatCompare, boardRoot, boardStatus, scanBoardRows } from "../src/board-compare.mjs";
import { anonymizeBoardRows } from "../src/peer-anon.mjs";

const idHash = (id) => createHash("sha256").update(id).digest("hex");
const row = (id, o = {}) => ({ rollup: id, idHash: idHash(id), posts: 5, lag: 0, batches: 3, verified: 3, fraud: 0, rejected: 0, ok: true, stateRoot: "aa", rootBatch: 2, ...o });
const snap = (...rows) => ({ rows });

test("idHash is sha256 hex of the id and survives anonymizing without leaking the id", () => {
  assert.equal(idHash("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  const out = anonymizeBoardRows([row("secret-team")]);
  assert.equal(out[0].rollup, "net-01");
  assert.equal(out[0].idHash, idHash("secret-team"));
  assert.ok(!JSON.stringify(out).includes("secret-team"));
});

test("identical boards: all matched, nothing advanced or different", () => {
  const r = compareBoard(snap(row("a"), row("b")), snap(row("a"), row("b")));
  assert.equal(r.matched, 2); assert.equal(r.total, 2);
  assert.deepEqual([r.advanced.length, r.differ.length, r.missingLive.length, r.missingSnapshot.length], [0, 0, 0, 0]);
  assert.equal(r.ok, true);
  assert.match(formatCompare(r), /2\/2 rows matched, 0 advanced, 0 roots differ/);
});

test("rows are matched by idHash, not by position or label", () => {
  const r = compareBoard(snap(row("a"), row("b")), snap(row("b", { rollup: "net-07" }), row("a")));
  assert.equal(r.matched, 2);
});

test("a row that only gained batches is advanced, not differ", () => {
  const r = compareBoard(snap(row("a")), snap(row("a", { batches: 5, verified: 5, rootBatch: 4, stateRoot: "bb" })));
  assert.equal(r.advanced.length, 1); assert.equal(r.differ.length, 0); assert.equal(r.ok, true);
  assert.match(formatCompare(r), /1\/1 rows matched, 1 advanced, 0 roots differ/);
});

test("same batch count and different root differs", () => {
  const r = compareBoard(snap(row("a")), snap(row("a", { stateRoot: "cc" })));
  assert.equal(r.differ.length, 1); assert.equal(r.ok, false);
});

test("fewer verified batches than the snapshot differs", () => {
  assert.equal(compareBoard(snap(row("a")), snap(row("a", { batches: 2, verified: 2 }))).differ.length, 1);
});

test("new fraud is a difference even when batches advanced", () => {
  const r = compareBoard(snap(row("a")), snap(row("a", { batches: 5, verified: 4, fraud: 1, ok: false })));
  assert.equal(r.differ.length, 1); assert.equal(r.advanced.length, 0);
});

test("advanced rows with the same rootBatch but another root differ", () => {
  const r = compareBoard(snap(row("a")), snap(row("a", { batches: 5, verified: 5, stateRoot: "zz" })));
  assert.equal(r.differ.length, 1);
});

test("a rollup missing live fails; a new live rollup alone does not", () => {
  const r = compareBoard(snap(row("a"), row("gone")), snap(row("a"), row("new")));
  assert.equal(r.matched, 1); assert.equal(r.missingLive.length, 1); assert.equal(r.missingSnapshot.length, 1);
  assert.equal(r.ok, false);
  const n = compareBoard(snap(row("a")), snap(row("a"), row("new")));
  assert.equal(n.ok, true); assert.equal(n.missingSnapshot.length, 1);
  assert.match(formatCompare(n), /1\/1 rows matched, 0 advanced, 0 roots differ, 1 new/);
  assert.match(formatCompare(compareBoard(snap(row("a")), snap(row("a")))), /0 new/);
});

test("a row changing from verified to skipped note differs", () => {
  const r = compareBoard(snap(row("a")), snap({ rollup: "net-01", idHash: idHash("a"), note: "not based (zk/private): skipped" }));
  assert.equal(r.differ.length, 1);
});

test("a rollup with 0 batches is never verified and never 'all roots match'", () => {
  const z = row("z", { batches: 0, verified: 0, stateRoot: undefined, rootBatch: undefined });
  const r = compareBoard(snap(z), snap(z));
  assert.equal(r.matched, 1);
  assert.equal(r.verifiedRows, 0);
  assert.equal(r.noBatches, 1);
  assert.doesNotMatch(formatCompare(r), /all roots match/);
});

test("old snapshot without idHash matches nothing and says so", () => {
  const r = compareBoard(snap({ rollup: "net-01", batches: 1 }), snap(row("a")));
  assert.equal(r.matched, 0); assert.equal(r.ok, false);
  assert.match(formatCompare(r), /no idHash/);
});

test("batch count alone decides: fewer batches differs, more (rejected) batches advanced, verified unchanged", () => {
  assert.equal(compareBoard(snap(row("a")), snap(row("a", { batches: 2 }))).differ.length, 1);
  const r = compareBoard(snap(row("a")), snap(row("a", { batches: 4, rootBatch: 3, stateRoot: "q" })));
  assert.equal(r.advanced.length, 1); assert.equal(r.differ.length, 0);
});

test("boardRoot is the chain's own stateRoot for rootBatch, not a hash of our replay", () => {
  const bs = [{ batchIndex: 1, stateRoot: "ab".repeat(32) }, { batchIndex: 2, stateRoot: "CD".repeat(32) }];
  assert.deepEqual(boardRoot(bs, 2), { rootBatch: 2, stateRoot: "cd".repeat(32) });
  assert.deepEqual(boardRoot(bs, 1), { rootBatch: 1, stateRoot: "ab".repeat(32) });
  assert.deepEqual(boardRoot(bs, 9), {});
  assert.deepEqual(boardRoot(bs, undefined), {});
  assert.deepEqual(boardRoot([], 1), {});
});

test("boardStatus: 0 batches never says 'all roots match'; only batches with matching roots do", () => {
  assert.doesNotMatch(boardStatus({ batches: 0, verified: 0, fraud: 0 }), /all roots match|verified|re-executed/);
  assert.match(boardStatus({ batches: 0, verified: 0, fraud: 0 }), /0 batches: nothing to verify/);
  assert.match(boardStatus({ batches: 3, verified: 3, fraud: 0 }), /3 batches re-executed, all roots match/);
  assert.match(boardStatus({ batches: 3, verified: 2, fraud: 1 }), /1 FRAUD/);
  assert.doesNotMatch(boardStatus({ batches: 3, verified: 2, fraud: 1 }), /all roots match/);
  assert.equal(boardStatus({ note: "skipped x" }), "skipped x");
});

test("an empty snapshot is never ok, even with new live rows", () => {
  assert.equal(compareBoard(snap(), snap(row("new"))).ok, false);
});

test("board scans rollups concurrently up to the limit and preserves listing order", { timeout: 2000 }, async () => {
  let active = 0;
  let peak = 0;
  const finished = [];
  let releaseFirst;
  const secondFinished = new Promise((resolve) => { releaseFirst = resolve; });
  const rows = await scanBoardRows([1, 2, 3], 2, async (id) => {
    peak = Math.max(peak, ++active);
    if (id === 1) await secondFinished;
    finished.push(id);
    if (id === 2) releaseFirst();
    active--;
    return { id };
  });
  assert.equal(peak, 2);
  assert.equal(finished[0], 2);
  assert.deepEqual(rows, [{ id: 1 }, { id: 2 }, { id: 3 }]);
});
