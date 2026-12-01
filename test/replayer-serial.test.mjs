import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Keep the replay snapshot out of the user's ~/.config/bergwacht.
process.env.BERGWACHT_DIR = mkdtempSync(path.join(tmpdir(), "bw-serial-"));
const { Replayer } = await import("../src/watchtower.mjs");

const wrong = { batchIndex: 5, submittedAt: 100, status: "submitted", inboxStart: 0, inboxEnd: 2 };
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

class Fake extends Replayer {
  constructor() {
    super("serial-test", { listBatches: async () => { await delay(5); return [wrong]; } });
    this.checks = 0;
  }
  async check() { this.checks++; await delay(20); return { valid: false, entries: [], proof: new Uint8Array(1), proofChecks: true, honestRoot: "00" }; }
}

test("a sync without onBatch (solvency) running alongside the event sync does not swallow a fraud report", async () => {
  const r = new Fake();
  const seen = [];
  await Promise.all([r.sync(), r.sync({ onBatch: (b, v, fresh) => seen.push([b.batchIndex, v.valid, fresh]) })]);
  assert.deepEqual(seen, [[5, false, true]]);
});

test("a batch first seen by a sync without onBatch is still reported to the next onBatch, once", async () => {
  const r = new Fake();
  await r.sync();
  const seen = [];
  await r.sync({ onBatch: (b, v, fresh) => seen.push(fresh) });
  await r.sync({ onBatch: (b, v, fresh) => seen.push(fresh) });
  assert.deepEqual(seen, [true]);
});

test("overlapping syncs run one after the other, never interleaved", async () => {
  const r = new Fake();
  let inFlight = 0, maxInFlight = 0;
  const orig = r.check.bind(r);
  r.check = async (...a) => { inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); try { return await orig(...a); } finally { inFlight--; } };
  await Promise.all([r.sync(), r.sync(), r.sync({ onBatch: () => {} })]);
  assert.equal(maxInFlight, 1);
});

test("a status change is reported again, as not fresh", async () => {
  const r = new Fake();
  const seen = [];
  const cb = (b, v, fresh) => seen.push([b.status, fresh]);
  await r.sync({ onBatch: cb });
  wrong.status = "finalized";
  try { await r.sync({ onBatch: cb }); } finally { wrong.status = "submitted"; }
  assert.deepEqual(seen, [["submitted", true], ["finalized", false]]);
});

test("a failed onBatch is reported again on the next sync; a failed sync does not block later ones", async () => {
  const r = new Fake();
  let calls = 0;
  await assert.rejects(r.sync({ onBatch: () => { calls++; throw new Error("REST down"); } }));
  const seen = [];
  await r.sync({ onBatch: (b, v, fresh) => seen.push(fresh) });
  assert.equal(calls, 1);
  assert.deepEqual(seen, [true], "the fraud report was not lost");
});

test("a batch the chain already rejected is still reported, with our replay's verdict", async () => {
  const r = new Fake();
  const rej = { ...wrong, batchIndex: 6, submittedAt: 120, status: "rejected" };
  r.listBatches = async () => [rej];
  const seen = [];
  await r.sync({ onBatch: (b, v) => seen.push([b.batchIndex, v.rejected, v.valid]) });
  assert.deepEqual(seen, [[6, true, false]]);
});
