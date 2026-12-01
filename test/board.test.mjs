import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.BERGWACHT_DIR = mkdtempSync(path.join(tmpdir(), "bw-board-"));
const { boardResponse, boardView, qdayView, eventView } = await import("../src/server.mjs");

const raw = {
  at: "2026-12-01T20:10:36.650Z", height: 11106105,
  rows: [
    { rollup: "a", posts: 67, lag: 0, batches: 5, verified: 5, fraud: 0, rejected: 0, lastBatchAgo: 3227, ok: true },
    { rollup: "b", posts: 9, lag: 0, batches: 2, verified: 1, fraud: 1, rejected: 0, lastBatchAgo: 10, ok: false },
    { rollup: "c", note: "not based (zk/private): skipped" },
    { rollup: "d", posts: 18, lag: 0, note: "history pruned by the node: cannot re-execute from genesis" },
    { rollup: "e", posts: 36017, lag: 15, note: ">6000 posts: skipped (use --max-posts)" },
  ],
};
const file = (o) => { const f = path.join(process.env.BERGWACHT_DIR, `b${Math.random()}.json`); writeFileSync(f, typeof o === "string" ? o : JSON.stringify(o)); return f; };

test("boardView keeps the snapshot's time and height and classifies every row", () => {
  const v = boardView(raw);
  assert.equal(v.at, raw.at);
  assert.equal(v.height, 11106105);
  assert.deepEqual(v.rows.map((r) => r.state), ["verified", "fraud", "skipped", "pruned", "skipped"]);
  assert.equal(v.rows[3].pruned, true);
  assert.equal(v.rows[0].verified, 5);
  assert.equal(v.rows[0].lastBatchAgo, 3227);
  assert.equal(v.rows[1].fraud, 1);
});

test("boardView totals: batches verified and frauds", () => {
  const v = boardView(raw);
  assert.equal(v.totals.verified, 6);
  assert.equal(v.totals.fraud, 1);
  assert.equal(v.totals.pruned, 1);
});

test("/api/board serves the file: 200 with rows", () => {
  const r = boardResponse(file(raw));
  assert.equal(r.code, 200);
  assert.equal(r.body.rows.length, 5);
});

test("/api/board: missing file is a 404 with a message, not a crash", () => {
  const r = boardResponse(path.join(process.env.BERGWACHT_DIR, "nope.json"));
  assert.equal(r.code, 404);
  assert.match(r.body.error, /network-board/);
});

test("/api/board: corrupt file is a 500 with a message", () => {
  const r = boardResponse(file("{not json"));
  assert.equal(r.code, 500);
  assert.ok(r.body.error);
});

const qday = { t: "x", kind: "qday", balanceUntouched: true, results: [
  { what: "drain wallet", refused: true, reason: "hybrid PQC signature required" },
  { what: "post as Ana", refused: false },
] };

test("qdayView: each attempt with verdict and the chain's reason, plus balance", () => {
  const v = qdayView(qday);
  assert.equal(v.attempts.length, 2);
  assert.deepEqual(v.attempts[0], { what: "drain wallet", verdict: "refused", reason: "hybrid PQC signature required" });
  assert.equal(v.attempts[1].verdict, "ACCEPTED");
  assert.equal(v.attempts[1].reason, null);
  assert.equal(v.balanceUntouched, true);
  assert.equal(v.allRefused, false);
});

test("qdayView: all refused and balance moved are reported as such", () => {
  const v = qdayView({ kind: "qday", results: [{ what: "w", refused: true }], balanceUntouched: false });
  assert.equal(v.allRefused, true);
  assert.equal(v.balanceUntouched, false);
});

test("qdayView: a malformed event does not throw", () => {
  assert.deepEqual(qdayView({ kind: "qday" }).attempts, []);
});

test("eventView adds qday only to qday events", () => {
  assert.ok(eventView(qday).qday);
  assert.equal(eventView({ kind: "tx" }).qday, undefined);
});

test("boardView: fraud counts alone, or ok=false alone, each make the row fraud", () => {
  const v = boardView({ rows: [{ rollup: "x", fraud: 1, ok: true, verified: 1 }, { rollup: "y", fraud: 0, ok: false, verified: 1 }, { rollup: "z", fraud: 0, ok: true, verified: 1 }] });
  assert.deepEqual(v.rows.map((r) => r.state), ["fraud", "fraud", "verified"]);
});

test("qdayView: an event without results or balance flag claims nothing", () => {
  const v = qdayView({ kind: "qday" });
  assert.equal(v.allRefused, false);
  assert.equal(v.balanceUntouched, false);
  assert.equal(qdayView({ kind: "qday", results: [{ what: "w", refused: true }], balanceUntouched: "yes" }).balanceUntouched, false);
});

test("boardView totals split the rows: re-executed, pruned, skipped, seen", () => {
  const t = boardView(raw).totals;
  assert.equal(t.rollups, 5);
  assert.equal(t.reexecuted, 2);
  assert.equal(t.pruned, 1);
  assert.equal(t.skipped, 2);
  assert.equal(t.reexecuted + t.pruned + t.skipped, t.rollups);
});

// Invariants, not fixed numbers: a new `bergwacht board` run must not break `npm test` (review of PR #52).
test("the real snapshot: totals partition the rows, roots checked never exceed re-executed", async () => {
  const { readFileSync } = await import("node:fs");
  const t = boardView(JSON.parse(readFileSync(new URL("../evidence/network-board.json", import.meta.url), "utf8"))).totals;
  assert.equal(t.reexecuted + t.pruned + t.skipped, t.rollups);
  assert.ok(t.rootsChecked <= t.reexecuted);
});

test("a re-executed rollup with 0 batches is flagged noBatches, one with batches is not", () => {
  const v = boardView({ rows: [{ rollup: "q", posts: 249, lag: 249, batches: 0, verified: 0, fraud: 0, ok: true }, { rollup: "r", batches: 3, verified: 3, fraud: 0, ok: true }] });
  assert.equal(v.rows[0].noBatches, true);
  assert.equal(v.rows[0].state, "verified");
  assert.equal(v.rows[1].noBatches, false);
  // re-executed counts both; roots were compared only where there was a batch
  assert.equal(v.totals.reexecuted, 2);
  assert.equal(v.totals.rootsChecked, 1);
});
