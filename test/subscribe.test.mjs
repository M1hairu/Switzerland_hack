import { test } from "node:test";
import assert from "node:assert/strict";
import { batchQuery, parseBatchEvent } from "../src/subscribe.mjs";

// The shape CometBFT pushes over /websocket for a Tx event (trimmed to what we read).
const event = (rollups, indices, height = "11110100", hash = "ABCD") => ({
  jsonrpc: "2.0", id: 1,
  result: {
    query: "…",
    data: { type: "tendermint/event/Tx", value: { TxResult: { height, tx: "…" } } },
    events: { "batch_submitted.rollup_id": rollups, "batch_submitted.batch_index": indices, "tx.hash": [hash], "tx.height": [height] },
  },
});

test("the query subscribes to batch submissions of one rollup only", () => {
  assert.equal(batchQuery("bergwacht-1"), "tm.event='Tx' AND batch_submitted.rollup_id='bergwacht-1'");
  assert.throws(() => batchQuery("x' OR 1=1"), /rollup id/);
  assert.throws(() => batchQuery("bergwacht-1' OR tm.event='NewBlock"), /rollup id/);
  assert.equal(batchQuery("my_rollup.v2"), "tm.event='Tx' AND batch_submitted.rollup_id='my_rollup.v2'", "the RDK allows . and _");
});

test("a batch submission on our rollup is parsed", () => {
  assert.deepEqual(parseBatchEvent(event(["bergwacht-1"], ["5"]), "bergwacht-1"),
    [{ rollupId: "bergwacht-1", batchIndex: 5, height: 11110100, txHash: "ABCD" }]);
});

test("one tx submitting batches to several rollups: only ours", () => {
  assert.deepEqual(parseBatchEvent(event(["other-1", "bergwacht-1"], ["9", "6"]), "bergwacht-1").map((b) => b.batchIndex), [6]);
});

test("the subscribe acknowledgement, other rollups and garbage give nothing", () => {
  assert.deepEqual(parseBatchEvent({ jsonrpc: "2.0", id: 1, result: {} }, "bergwacht-1"), []);
  assert.deepEqual(parseBatchEvent(event(["other-1"], ["1"]), "bergwacht-1"), []);
  assert.deepEqual(parseBatchEvent(null, "bergwacht-1"), []);
  assert.deepEqual(parseBatchEvent({ result: { events: { "batch_submitted.rollup_id": ["bergwacht-1"] } } }, "bergwacht-1"), []);
});
