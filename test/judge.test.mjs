import { test } from "node:test";
import assert from "node:assert/strict";
import { CHECK_KINDS, label, summarize, findWithdrawalTx, readWithdrawalTx, exitCode } from "../src/judge-checks.mjs";

const H = "1506DF0148".padEnd(64, "A");
const WD = "/qorechain.rdk.v1.MsgExecuteWithdrawal";
const txBody = ({ code = 0, messages = [{ "@type": WD, rollup_id: "bergwacht-1", withdrawal_index: "0" }] } = {}) =>
  ({ tx: { body: { messages } }, tx_response: { height: "12345", txhash: H, code } });
const opts = (body) => ({ fetch: async () => ({ ok: true, status: 200, json: async () => body }), base: "http://x", rollupId: "bergwacht-1", index: 0 });

const md = `| 2026-12-01 21:16 | ben withdraws #0: 0.25 QOR from the rollup | [1506DF0148…](https://explore.qore.network/qorechain-diana/tx/${H}) |\n` +
  `| x | watcher withdraws #1: 0.3 QOR | [8EFB…](https://explore.qore.network/qorechain-diana/tx/${"B".repeat(64)}) |`;

test("every check has a kind of chain or file; 4 and 6 are file-only", () => {
  for (let i = 1; i <= 6; i++) assert.match(CHECK_KINDS[i], /^(chain|file)$/);
  assert.equal(CHECK_KINDS[2], "chain");
  assert.equal(CHECK_KINDS[4], "file");
  assert.equal(CHECK_KINDS[6], "file");
});

test("a file-only check never prints PASS", () => {
  assert.equal(label({ kind: "file", pass: true }), "file present");
  assert.equal(label({ kind: "chain", pass: true }), "PASS");
  assert.equal(label({ kind: "chain", pass: false }), "FAIL");
  assert.equal(label({ kind: "file", pass: false }), "FAIL");
  assert.equal(label({ kind: "chain", pass: true, skipped: true }), "skipped (offline)");
});

test("summary counts chain and file checks separately and never says all six PASS", () => {
  const s = summarize([
    { kind: "chain", pass: true }, { kind: "chain", pass: true, skipped: true }, { kind: "chain", pass: false },
    { kind: "file", pass: true }, { kind: "file", pass: true }, { kind: "file", pass: false },
  ]);
  assert.match(s, /chain: 1 PASS, 1 skipped \(offline\), 1 FAIL/);
  assert.match(s, /file: 2 present, 1 FAIL/);
  assert.doesNotMatch(s, /all six PASS/);
});

test("findWithdrawalTx picks the tx of withdrawal #0", () => {
  assert.equal(findWithdrawalTx(md, 0), H);
  assert.equal(findWithdrawalTx(md, 1), "B".repeat(64));
  assert.equal(findWithdrawalTx("nothing", 0), null);
});

test("readWithdrawalTx returns height and hash from the chain", async () => {
  const f = async (url) => {
    assert.ok(url.endsWith(`/cosmos/tx/v1beta1/txs/${H}`));
    return { ok: true, status: 200, json: async () => txBody() };
  };
  assert.deepEqual(await readWithdrawalTx(H, { fetch: f, base: "http://x", rollupId: "bergwacht-1", index: 0 }), { height: 12345, hash: H });
});

test("readWithdrawalTx: failed tx and 404 throw; network error is skipped", async () => {
  const bad = async () => ({ ok: true, status: 200, json: async () => txBody({ code: 5 }) });
  await assert.rejects(readWithdrawalTx(H, { fetch: bad, base: "http://x", rollupId: "bergwacht-1", index: 0 }), /code 5/);
  const nf = async () => ({ ok: false, status: 404, json: async () => ({}) });
  await assert.rejects(readWithdrawalTx(H, { fetch: nf, base: "http://x", rollupId: "bergwacht-1", index: 0 }), /404/);
  const off = async () => { throw new TypeError("fetch failed"); };
  assert.deepEqual(await readWithdrawalTx(H, { fetch: off, base: "http://x", rollupId: "bergwacht-1", index: 0 }), { skipped: true });
});

test("a succeeded tx that is not a MsgExecuteWithdrawal is refused", async () => {
  const post = { "@type": "/qorechain.rdk.v1.MsgPostRollupData", rollup_id: "bergwacht-1" };
  await assert.rejects(readWithdrawalTx(H, opts(txBody({ messages: [post, post] }))), /has no \/qorechain.rdk.v1.MsgExecuteWithdrawal message/);
});

test("a withdrawal for another rollup or another index is refused", async () => {
  await assert.rejects(readWithdrawalTx(H, opts(txBody({ messages: [{ "@type": WD, rollup_id: "other-1", withdrawal_index: "0" }] }))), /another rollup/);
  await assert.rejects(readWithdrawalTx(H, opts(txBody({ messages: [{ "@type": WD, rollup_id: "bergwacht-1", withdrawal_index: "1" }] }))), /no MsgExecuteWithdrawal with withdrawal_index/);
});

test("exit code: 0 clean, 1 on FAIL, 3 when a chain check was skipped offline", () => {
  const ok = { kind: "chain", pass: true };
  assert.equal(exitCode([ok, { kind: "file", pass: true }]), 0);
  assert.equal(exitCode([ok, { kind: "chain", pass: true, skipped: true }]), 3);
  assert.equal(exitCode([{ kind: "chain", pass: true, skipped: true }, { kind: "chain", pass: false }]), 1);
  assert.match(summarize([{ kind: "chain", pass: true, skipped: true }]), /NOT VERIFIED/);
  assert.doesNotMatch(summarize([ok]), /NOT VERIFIED/);
});

test("summary prints the exit code the process will really use", () => {
  const skip = { kind: "chain", pass: true, skipped: true };
  const clean = summarize([skip, { kind: "file", pass: true }]);
  assert.match(clean, /\(exit 3\)/);
  const failing = [skip, { kind: "chain", pass: false }];
  const s = summarize(failing);
  assert.equal(exitCode(failing), 1);
  assert.doesNotMatch(s, /exit 3/);
  assert.match(s, /\(exit 1\)/);
  assert.doesNotMatch(summarize([{ kind: "chain", pass: true }]), /exit 3/);
});

test("a chain check that failed only because the transport failed counts as skipped, not FAIL", async () => {
  const { transportSkip } = await import("../src/judge-checks.mjs");
  const failed = { kind: "chain", pass: false, detail: "fetch failed" };
  const s = transportSkip(failed, true);
  assert.equal(s.pass, true);
  assert.equal(s.skipped, true);
  assert.deepEqual(transportSkip(failed, false), failed);
  const file = { kind: "file", pass: false, detail: "x" };
  assert.deepEqual(transportSkip(file, true), file);
  assert.equal(exitCode([s]), 3);
});
