import { test } from "node:test";
import assert from "node:assert/strict";
import { createChallengeClock } from "../src/challenge-clock.mjs";

test("summary() shape is unchanged when the clock only increases", () => {
  let t = 1000;
  const clock = createChallengeClock({ now: () => t });
  assert.equal(clock.detected("b1"), 1000);
  t = 1050;
  clock.broadcast("b1");
  t = 1200;
  clock.included("b1");
  assert.deepEqual(clock.summary(), {
    count: 1,
    medianMsToInclude: 200,
    rows: [{
      key: "b1",
      detectedAt: 1000,
      lie: "stateRoot",
      broadcastAt: 1050,
      msDetectToBroadcast: 50,
      includedAt: 1200,
      msDetectToInclude: 200,
    }],
  });
});

test("detected, broadcast and included ignore a backwards now() for that key", () => {
  let t = 5000;
  const clock = createChallengeClock({ now: () => t });
  assert.equal(clock.detected("k", { lie: "stateRoot" }), 5000);

  t = 4000;
  assert.equal(clock.detected("k", { lie: "withdrawalsRoot" }), 5000);
  assert.deepEqual(clock.rows.get("k"), { detectedAt: 5000, lie: "stateRoot" });

  t = 5100;
  clock.broadcast("k");
  assert.equal(clock.rows.get("k").broadcastAt, 5100);
  assert.equal(clock.rows.get("k").msDetectToBroadcast, 100);

  t = 5050;
  assert.equal(clock.detected("k", { lie: "withdrawalsRoot" }), 5000);
  clock.broadcast("k");
  clock.included("k");
  assert.deepEqual(clock.rows.get("k"), {
    detectedAt: 5000,
    lie: "stateRoot",
    broadcastAt: 5100,
    msDetectToBroadcast: 100,
  });

  t = 5300;
  clock.included("k");
  assert.equal(clock.rows.get("k").includedAt, 5300);
  assert.equal(clock.rows.get("k").msDetectToInclude, 300);

  t = 5200;
  clock.included("k");
  clock.broadcast("k");
  assert.equal(clock.rows.get("k").includedAt, 5300);
  assert.equal(clock.rows.get("k").msDetectToInclude, 300);
  assert.equal(clock.rows.get("k").broadcastAt, 5100);
  assert.equal(clock.rows.get("k").msDetectToBroadcast, 100);

  const summary = clock.summary();
  assert.equal(summary.medianMsToInclude, 300);
  assert.ok(summary.medianMsToInclude >= 0);
  for (const row of summary.rows) {
    if (row.msDetectToInclude != null) assert.ok(row.msDetectToInclude >= 0);
    if (row.msDetectToBroadcast != null) assert.ok(row.msDetectToBroadcast >= 0);
  }
});

test("a sample earlier than detect does not store a negative latency", () => {
  let t = 1000;
  const clock = createChallengeClock({ now: () => t });
  clock.detected("b");
  t = 900;
  clock.broadcast("b");
  clock.included("b");
  const row = clock.rows.get("b");
  assert.equal(row.detectedAt, 1000);
  assert.equal(row.broadcastAt, undefined);
  assert.equal(row.includedAt, undefined);
  assert.equal(row.msDetectToBroadcast, undefined);
  assert.equal(row.msDetectToInclude, undefined);
  assert.deepEqual(clock.summary(), {
    count: 1,
    medianMsToInclude: null,
    rows: [{ key: "b", detectedAt: 1000, lie: "stateRoot" }],
  });
});

test("a second detect at the same timestamp is recorded", () => {
  let t = 1000;
  const clock = createChallengeClock({ now: () => t });
  assert.equal(clock.detected("k", { lie: "stateRoot" }), 1000);
  assert.equal(clock.detected("k", { lie: "withdrawalsRoot" }), 1000);
  assert.deepEqual(clock.rows.get("k"), { detectedAt: 1000, lie: "withdrawalsRoot" });
  t = 1100;
  clock.broadcast("k");
  clock.included("k");
  assert.equal(clock.detected("k", { lie: "stateRoot" }), 1100);
  assert.deepEqual(clock.rows.get("k"), { detectedAt: 1100, lie: "stateRoot" });
});

test("the same timestamp is accepted and latency stays zero", () => {
  let t = 1000;
  const clock = createChallengeClock({ now: () => t });
  clock.detected("k");
  clock.broadcast("k");
  clock.included("k");
  const row = clock.rows.get("k");
  assert.equal(row.broadcastAt, 1000);
  assert.equal(row.includedAt, 1000);
  assert.equal(row.msDetectToBroadcast, 0);
  assert.equal(row.msDetectToInclude, 0);
  assert.equal(clock.summary().medianMsToInclude, 0);
});

test("a backwards sample on one key does not freeze another key", () => {
  let t = 1000;
  const clock = createChallengeClock({ now: () => t });
  clock.detected("a");
  t = 2000;
  clock.detected("b");
  t = 1500;
  clock.broadcast("a");
  clock.included("a");
  clock.broadcast("b");
  clock.included("b");
  assert.equal(clock.rows.get("a").broadcastAt, 1500);
  assert.equal(clock.rows.get("a").includedAt, 1500);
  assert.equal(clock.rows.get("a").msDetectToBroadcast, 500);
  assert.equal(clock.rows.get("a").msDetectToInclude, 500);
  assert.equal(clock.rows.get("b").detectedAt, 2000);
  assert.equal(clock.rows.get("b").broadcastAt, undefined);
  assert.equal(clock.rows.get("b").includedAt, undefined);
  assert.equal(clock.rows.get("b").msDetectToBroadcast, undefined);
  assert.equal(clock.rows.get("b").msDetectToInclude, undefined);
  const summary = clock.summary();
  assert.equal(summary.count, 2);
  assert.equal(summary.medianMsToInclude, 500);
  for (const row of summary.rows) {
    if (row.msDetectToInclude != null) assert.ok(row.msDetectToInclude >= 0);
    if (row.msDetectToBroadcast != null) assert.ok(row.msDetectToBroadcast >= 0);
  }
});

test("a timestamp one millisecond earlier than the last sample is refused", () => {
  let t = 1000;
  const clock = createChallengeClock({ now: () => t });
  clock.detected("k");
  t = 1001;
  clock.broadcast("k");
  t = 1000;
  clock.included("k");
  clock.broadcast("k");
  assert.equal(clock.rows.get("k").broadcastAt, 1001);
  assert.equal(clock.rows.get("k").msDetectToBroadcast, 1);
  assert.equal(clock.rows.get("k").includedAt, undefined);
  assert.equal(clock.rows.get("k").msDetectToInclude, undefined);
  t = 999;
  assert.equal(clock.detected("k", { lie: "withdrawalsRoot" }), 1000);
  assert.equal(clock.rows.get("k").detectedAt, 1000);
  assert.equal(clock.rows.get("k").lie, "stateRoot");
  assert.equal(clock.rows.get("k").broadcastAt, 1001);
  const summary = clock.summary();
  assert.equal(summary.medianMsToInclude, null);
  for (const row of summary.rows) {
    if (row.msDetectToInclude != null) assert.ok(row.msDetectToInclude >= 0);
    if (row.msDetectToBroadcast != null) assert.ok(row.msDetectToBroadcast >= 0);
  }
});

test("broadcast and included do nothing for an unknown key", () => {
  const clock = createChallengeClock({ now: () => 10 });
  clock.broadcast("missing");
  clock.included("missing");
  assert.deepEqual(clock.summary(), { count: 0, medianMsToInclude: null, rows: [] });
});
