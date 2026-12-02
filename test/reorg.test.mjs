import { test } from "node:test";
import assert from "node:assert/strict";
import { rewind } from "../src/reorg.mjs";

test("tip 90 drops height 95 and keeps height 90", () => {
  const verdicts = [
    { height: 80, id: "below", reason: "root" },
    { height: 90, id: "at-tip", reason: "withdrawals" },
    { height: 91, id: "one-above", reason: "root" },
    { height: 95, id: "reorged", reason: "state" },
  ];
  const { kept, dropped } = rewind(verdicts, 90);
  assert.deepEqual(kept.map((v) => v.height), [80, 90]);
  assert.deepEqual(kept.map((v) => v.id), ["below", "at-tip"]);
  assert.equal(kept[1].reason, "withdrawals");
  assert.deepEqual(dropped.map((v) => v.height), [91, 95]);
  assert.deepEqual(dropped.map((v) => v.id), ["one-above", "reorged"]);
  assert.equal(dropped[1].reason, "state");
  assert.equal(verdicts.length, 4);
});

test("a tip above every height drops nothing", () => {
  const verdicts = [
    { height: 90, id: "a" },
    { height: 95, id: "b" },
    { height: 100, id: "c" },
  ];
  const { kept, dropped } = rewind(verdicts, 101);
  assert.deepEqual(dropped, []);
  assert.deepEqual(kept, verdicts);
});

test("every row above the tip is dropped and an empty list drops nothing", () => {
  const { kept, dropped } = rewind([], 90);
  assert.deepEqual(kept, []);
  assert.deepEqual(dropped, []);
  const above = [{ height: 100, id: "gone" }, { height: 110, id: "also" }];
  const rewound = rewind(above, 90);
  assert.deepEqual(rewound.kept, []);
  assert.deepEqual(rewound.dropped, above);
});
