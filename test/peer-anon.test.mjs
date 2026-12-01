import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { anonymizeBoardRows, boardBrandHits } from "../src/peer-anon.mjs";

test("anonymizeBoardRows keeps our rollups and setoff-1, renumbers every other", () => {
  const rows = anonymizeBoardRows([
    { rollup: "setoff-1", verified: 1 },
    { rollup: "bergwacht-1", verified: 3 },
    { rollup: "brand-alpha", verified: 2 },
    { rollup: "other-peer", note: "x" },
  ]);
  assert.deepEqual(rows.map((r) => r.rollup), ["setoff-1", "bergwacht-1", "net-01", "net-02"]);
  assert.equal(boardBrandHits(rows).length, 0);
});

test("a leak is any id that is not ours, setoff-1 or net-NN — no list of other teams' names", () => {
  assert.equal(boardBrandHits([{ rollup: "some-other-team-1" }]).length, 1);
  assert.equal(boardBrandHits([{ rollup: "net-07" }, { rollup: "bergwacht-drill" }, { rollup: "setoff-1" }]).length, 0);
  assert.equal(boardBrandHits([{ rollup: "net-07", note: "seen on some-other-team-1" }]).length, 0, "notes are ours, ids are checked");
});

test("the committed board evidence is anonymized", () => {
  const j = JSON.parse(readFileSync(new URL("../evidence/network-board.json", import.meta.url), "utf8"));
  assert.ok(j.rows.length > 0);
  assert.deepEqual(boardBrandHits(j.rows), []);
});

test("anonymizing never adds a note (the dashboard reads a note as 'skipped')", () => {
  const [r] = anonymizeBoardRows([{ rollup: "some-other-team-1", verified: 4 }]);
  assert.equal(r.note, undefined);
});
