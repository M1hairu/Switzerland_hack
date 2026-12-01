import { test } from "node:test";
import assert from "node:assert/strict";
import { createChallengeTracker } from "../src/challenge-retry.mjs";

test("lost challenge hash is confirmed before resend", async () => {
  const sends = [];
  const tracker = createChallengeTracker({
    now: (() => { let t = 1_000_000; return () => (t += 60_000); })(),
    send: async (index, proof) => { sends.push({ index, proof }); return { hash: `h${sends.length}`, code: null }; },
    lookupTx: async (hash) => (hash === "h1" ? { code: 0, height: 9 } : null),
  });
  await tracker.tick([{ key: "b1", index: 1, status: "submitted", proofHex: "aa" }]);
  assert.equal(sends.length, 1);
  const after = await tracker.tick([{ key: "b1", index: 1, status: "submitted", proofHex: "aa" }]);
  assert.equal(sends.length, 1, "no resend after confirm");
  assert.equal(after.find((i) => i.key === "b1").ours.state, "included");
});

test("stops when batch is no longer submitted", async () => {
  const tracker = createChallengeTracker({
    now: () => 1,
    send: async () => ({ hash: "x", code: 0 }),
  });
  await tracker.tick([{ key: "b2", index: 2, status: "finalized", proofHex: "bb" }]);
  const row = tracker.incidents.get("b2");
  assert.equal(row.ours.state, "stopped");
});
