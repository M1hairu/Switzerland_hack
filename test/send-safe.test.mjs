import { test } from "node:test";
import assert from "node:assert/strict";
import { sendSafely, isNetworkError } from "../src/send-safe.mjs";

function fakeChain(script) {
  let seq = 7;
  const committed = new Map();
  let broadcasts = 0;
  let node = 0;
  const deps = {
    sequence: async () => seq,
    landed: async (s) => committed.get(s),
    broadcast: async () => {
      const step = script[broadcasts++] ?? "ok";
      const tx = `tx-${broadcasts}@node${node}`;
      if (step === "ok") { committed.set(seq++, tx); return tx; }
      if (step === "land-then-error") { committed.set(seq++, tx); throw new Error("fetch failed"); }
      if (step === "used-not-indexed") { seq++; throw new Error("fetch failed"); }
      if (step === "refused") throw new Error("deposit refused: insufficient funds | code 5");
      throw new Error("fetch failed");
    },
    failover: () => `node${++node}`,
    log: () => {},
    sleep: async () => {},
  };
  return { deps, committed, broadcasts: () => broadcasts };
}
const fast = { waitMs: 1, pollMs: 1 };

test("isNetworkError distinguishes refusals", () => {
  assert.equal(isNetworkError("fetch failed"), true);
  assert.equal(isNetworkError("deposit refused: insufficient funds | code 5"), false);
});

test("tx that lands despite network error is found, not resent", async () => {
  const f = fakeChain(["land-then-error"]);
  const { res, late } = await sendSafely(f.deps, fast);
  assert.equal(res, "tx-1@node0");
  assert.equal(late, true);
  assert.equal(f.broadcasts(), 1);
  assert.equal(f.committed.size, 1);
});

test("lost tx is resent once through failover", async () => {
  const f = fakeChain(["lost", "ok"]);
  const { res, late } = await sendSafely(f.deps, fast);
  assert.equal(res, "tx-2@node1");
  assert.equal(late, false);
  assert.equal(f.committed.size, 1);
});

test("used sequence without index is never resent", async () => {
  const f = fakeChain(["used-not-indexed", "ok"]);
  await assert.rejects(() => sendSafely(f.deps, fast), /sequence 7 was used/);
  assert.equal(f.broadcasts(), 1);
});

test("chain refusal is not retried", async () => {
  const f = fakeChain(["refused", "ok"]);
  await assert.rejects(() => sendSafely(f.deps, fast), /refused/);
  assert.equal(f.broadcasts(), 1);
});
