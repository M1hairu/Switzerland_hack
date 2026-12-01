import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.BERGWACHT_DIR = mkdtempSync(path.join(tmpdir(), "bw-server-"));
const { Replayer } = await import("../src/watchtower.mjs");
const { verdictView, batchVerified } = await import("../src/server.mjs");

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const batch = { batchIndex: 5, submittedAt: 100, status: "submitted", inboxStart: 0, inboxEnd: 2 };

function fake({ fail = false } = {}) {
  const r = new Replayer("server-test", { listBatches: async () => { r.lists++; await delay(5); if (fail && r.lists > 1) throw new Error("REST down"); return [batch]; } });
  r.lists = 0;
  r.check = async (b, ledger, links) => ({ valid: true, entries: [], executed: [], withdrawals: [], ledger, links, honestRoot: "00" });
  return r;
}

test("a fresh replayer: the view is synced first, so the batch has a verdict", async () => {
  const r = fake();
  const { verdicts, syncError } = await verdictView(r)();
  assert.equal(syncError, null);
  assert.equal(verdicts.get("5@100").valid, true);
});

test("concurrent requests share one sync", async () => {
  const r = fake();
  const view = verdictView(r);
  await Promise.all([view(), view(), view()]);
  assert.equal(r.lists, 1);
  await view();
  assert.equal(r.lists, 2);
});

test("a failed sync still answers, with the error and the last-known verdicts", async () => {
  const r = fake({ fail: true });
  const view = verdictView(r);
  await view();
  const { verdicts, syncError } = await view();
  assert.match(syncError, /REST down/);
  assert.equal(verdicts.get("5@100").valid, true);
});

test("a sync that never finishes times out with an error instead of hanging", async () => {
  const r = fake();
  r.listBatches = () => new Promise(() => {});
  const { syncError } = await verdictView(r, { timeoutMs: 30 })();
  assert.match(syncError, /timed out/);
});

test("with a saved snapshot at batch 2, batches 0-2 report verified by the snapshot; a rejected one does not", async () => {
  const mk = (i, at, status) => ({ batchIndex: i, submittedAt: at, status, inboxStart: 0, inboxEnd: 2 });
  const listed = [mk(0, 10, "finalized"), mk(1, 20, "finalized"), mk(2, 30, "finalized"), mk(3, 40, "submitted")];
  const r = new Replayer("server-snap", { listBatches: async () => listed });
  r.final = { ...r.final, batchIndex: 2, lastSubmittedAt: 30 };
  r.check = async (b, ledger, links) => ({ valid: true, entries: [], executed: [], withdrawals: [], ledger, links, honestRoot: "00" });
  const view = await verdictView(r)();
  const of = (b) => batchVerified(b, view);
  assert.deepEqual(of(listed[0]), { verified: true, verifiedBy: "snapshot" });
  assert.deepEqual(of(listed[2]), { verified: true, verifiedBy: "snapshot" });
  assert.deepEqual(of(listed[3]), { verified: true, verifiedBy: "replay" });
  assert.deepEqual(of(mk(1, 20, "rejected")), { verified: null, verifiedBy: null });
  assert.deepEqual(of(mk(9, 99, "submitted")), { verified: null, verifiedBy: null });
});

test("after a timed-out first sync the view reports not ready, so overview answers 503 instead of waiting", async () => {
  const r = fake();
  r.listBatches = () => new Promise(() => {});
  const view = await verdictView(r, { timeoutMs: 20 })();
  assert.equal(view.ready, false);
  const ok = await verdictView(fake())();
  assert.equal(ok.ready, true);
});
