import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  bytesToHex, EMPTY_INBOX_ACC, encodeQledgerDeposit, encodeQledgerTx,
  kemKeypairFromSeed, qledgerAccumulate, qledgerKeypairFromSeed, signQledgerTx,
} from "@qorechain/rdk";
import { encodeLink } from "../src/replay.mjs";
import { sealInstruction } from "../src/sealed.mjs";
import { save } from "./fixtures/web-verify/fetch-fixture.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const chainId = "qorechain-diana";
const rollupId = "invoice-test";
const network = { chainId, rollupId };
const rf = "RF73INV20260042";
const poster = "qor1anafixture";
const auditor = "qor1auditorfixture";
const kemSeed = "11".repeat(64);
const benSeed = "22".repeat(32);
const ana = qledgerKeypairFromSeed("33".repeat(32));
const ben = qledgerKeypairFromSeed(benSeed);
const other = qledgerKeypairFromSeed("44".repeat(32));

function pair(nonce, amount, to = ben.accountId, ref = rf) {
  const txBytes = encodeQledgerTx(signQledgerTx({ ...network, ...ana, nonce, amount, to }));
  const post = sealInstruction({
    ...network, txBytes, signer: ana, body: { payer: "ana", payee: "ben", ref },
    recipients: [{ member: auditor, encapsulationKey: kemKeypairFromSeed(kemSeed).publicKey }],
  });
  return [post, txBytes];
}

function setup(t, pairs) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bw-invoice-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entries = [
    { poster, payload: encodeLink({ ...network, poster, ...ana }) },
    { poster: "deposit:qor1anafixture", payload: encodeQledgerDeposit(ana.accountId, 20_000_000_000_000_000n) },
    ...pairs.flatMap((payloads, i) => payloads.map((payload) => ({ poster, payload, txHash: String(i + 1).padStart(64, "0") }))),
  ].map((e, i) => ({ ...e, height: 1n, seq: i + 1 }));
  const head = entries.length;
  const acc = bytesToHex(qledgerAccumulate({ ...network, from: 0n, accFrom: EMPTY_INBOX_ACC, entries }));
  writeFileSync(path.join(dir, `inbox-${rollupId}.json`), JSON.stringify({
    maxHeight: 1, entries: entries.map((e) => [e.seq, String(e.height), e.poster, bytesToHex(e.payload), e.txHash]),
  }));
  writeFileSync(path.join(dir, "auditor.json"), JSON.stringify({ address: auditor, kemSeed }));
  writeFileSync(path.join(dir, "ben.json"), JSON.stringify({ l2Seed: benSeed, kemSeed }));

  return (batches, amount, ref = rf, payee = "ben") => {
    const file = path.join(dir, "chain.json.gz");
    const api = "/qorechain/rdk/v1";
    save(file, {
      [`${api}/inbox/${rollupId}`]: { status: 200, body: { inbox: { head_sequence: head, head_acc: acc } } },
      [`${api}/posted_data/${rollupId}/${head}`]: { status: 200, body: { posted_data: { sequence: head, inbox_acc: acc } } },
      [`${api}/batches/${rollupId}?limit=100`]: { status: 200, body: { batches } },
      [`${api}/batch/${rollupId}/${batches.length}`]: { status: 404, body: { code: 5, message: "batch not found" } },
    });
    const run = spawnSync(process.execPath, [
      "--import", "./test/fixtures/web-verify/fetch-fixture.mjs", "bin/bergwacht.mjs", "audit", "--invoice", ref, payee, amount,
    ], {
      cwd: ROOT, encoding: "utf8", timeout: 15000,
      env: { ...process.env, NO_COLOR: "1", FIXTURE_FILE: file, FIXTURE_RECORD: "", BERGWACHT_DIR: dir, BERGWACHT_ROLLUP: rollupId },
    });
    assert.equal(run.status, 0, run.stderr || run.error?.message);
    return run.stdout;
  };
}

const batch = (index, start, end, status = "finalized") => ({
  rollup_id: rollupId, batch_index: index, inbox_start: start, inbox_end: end, status,
});

test("audit credits a partial invoice in exact uQOR for the matching RF and L2 payee", (t) => {
  const run = setup(t, [
    pair(0, 9_007_199_254_740_993n),
    pair(1, 1_000_000n, other.accountId),
    pair(2, 1_000_000n, ben.accountId, "other invoice"),
  ]);
  assert.match(run([batch(0, 0, 8)], "9007199254.740995", "rf73 inv2 0260 042"),
    /partial: 9007199254740993 of 9007199254740995 uQOR final, 0 uQOR pending, 2 uQOR due/);
  const runSelfTransfer = setup(t, [pair(0, 3n, ana.accountId)]);
  assert.match(runSelfTransfer([batch(0, 0, 4)], "0.000003", rf, bytesToHex(ana.accountId)),
    /open: 0 of 3 uQOR final, 0 uQOR pending, 3 uQOR due/);
});

test("audit reports a replayed transaction as a duplicate and credits it once", (t) => {
  const payment = pair(0, 3n);
  const run = setup(t, [payment, payment, [payment[1]]]);
  const out = run([batch(0, 0, 7)], "0.000006");
  assert.match(out, /partial: 3 of 6 uQOR final, 0 uQOR pending, 3 uQOR due/);
  assert.match(out, /#6 duplicate of #4/);
  assert.match(out, /#7 duplicate of #4/);
});

test("audit closes after both equal installments reach final covering batches", (t) => {
  const run = setup(t, [pair(0, 3n), pair(1, 3n)]);
  assert.match(run([batch(0, 0, 5), batch(1, 5, 6, "submitted")], "0.000006"),
    /partial: 3 of 6 uQOR final, 3 uQOR pending, 3 uQOR due/);
  assert.match(run([batch(0, 0, 5), batch(1, 5, 6)], "0.000006"),
    /closed: 6 of 6 uQOR final, 0 uQOR pending, 0 uQOR due/);
  assert.match(run([batch(0, 0, 5), batch(1, 5, 6)], "0.000005"),
    /closed: 6 of 5 uQOR final, 0 uQOR pending, 0 uQOR due, 1 uQOR overpaid/);
});
