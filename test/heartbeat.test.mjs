import { test } from "node:test";
import assert from "node:assert/strict";
import { check } from "../src/heartbeat.mjs";

test("a peer silent for more than everyBlocks alarms", () => {
  const alarms = check({
    peers: [{ id: "tower-a", lastHeight: 10 }],
    nowHeight: 21,
    everyBlocks: 10,
  });
  assert.deepEqual(alarms, [{ id: "tower-a", lastHeight: 10, behind: 11 }]);
});

test("a fresh heartbeat does not alarm, including a gap of exactly everyBlocks", () => {
  assert.deepEqual(check({
    peers: [{ id: "tower-a", lastHeight: 20 }],
    nowHeight: 25,
    everyBlocks: 10,
  }), []);
  assert.deepEqual(check({
    peers: [{ id: "tower-a", lastHeight: 15 }],
    nowHeight: 25,
    everyBlocks: 10,
  }), []);
});

test("one block past the window alarms", () => {
  const alarms = check({
    peers: [{ id: "tower-a", lastHeight: 14 }],
    nowHeight: 25,
    everyBlocks: 10,
  });
  assert.deepEqual(alarms, [{ id: "tower-a", lastHeight: 14, behind: 11 }]);
});

test("a peer with no lastHeight alarms, including an explicit null", () => {
  assert.deepEqual(check({
    peers: [{ id: "tower-b" }],
    nowHeight: 5,
    everyBlocks: 10,
  }), [{ id: "tower-b", lastHeight: null, behind: null }]);
  assert.deepEqual(check({
    peers: [{ id: "tower-c", lastHeight: null }],
    nowHeight: 5,
    everyBlocks: 10,
  }), [{ id: "tower-c", lastHeight: null, behind: null }]);
});

test("height 0 is a heartbeat, not a missing one", () => {
  assert.deepEqual(check({
    peers: [{ id: "genesis", lastHeight: 0 }],
    nowHeight: 0,
    everyBlocks: 1,
  }), []);
  assert.deepEqual(check({
    peers: [{ id: "genesis", lastHeight: 0 }],
    nowHeight: 2,
    everyBlocks: 1,
  }), [{ id: "genesis", lastHeight: 0, behind: 2 }]);
});

test("only late and unseen peers alarm", () => {
  const alarms = check({
    peers: [
      { id: "fresh", lastHeight: 100 },
      { id: "late", lastHeight: 80 },
      { id: "unseen" },
      { id: "edge", lastHeight: 90 },
    ],
    nowHeight: 100,
    everyBlocks: 10,
  });
  assert.deepEqual(alarms.map((a) => a.id), ["late", "unseen"]);
  assert.equal(alarms.find((a) => a.id === "late").behind, 20);
});

test("a heartbeat newer than nowHeight does not alarm", () => {
  assert.deepEqual(check({
    peers: [{ id: "ahead", lastHeight: 50 }],
    nowHeight: 40,
    everyBlocks: 3,
  }), []);
});
