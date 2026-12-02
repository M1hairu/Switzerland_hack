import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { createRdkClient, RestClient } from "@qorechain/rdk";
import { fixtureFetch, load } from "./fixtures/web-verify/fetch-fixture.mjs";
import { checkFinalAnchors, CHECK_KINDS, label, summarize, findWithdrawalTx, readWithdrawalTx, exitCode, checkRejections, parseOnchain, pickRows, checkTxRows } from "../src/judge-checks.mjs";

const H = "1506DF0148".padEnd(64, "A");
const WD = "/qorechain.rdk.v1.MsgExecuteWithdrawal";
const txBody = ({ code = 0, messages = [{ "@type": WD, rollup_id: "bergwacht-1", withdrawal_index: "0" }] } = {}) =>
  ({ tx: { body: { messages } }, tx_response: { height: "12345", txhash: H, code } });
const opts = (body) => ({ fetch: async () => ({ ok: true, status: 200, json: async () => body }), base: "http://x", rollupId: "bergwacht-1", index: 0 });

const md = `| 2026-12-01 21:16 | ben withdraws #0: 0.25 QOR from the rollup | [1506DF0148…](https://explore.qore.network/qorechain-diana/tx/${H}) |\n` +
  `| x | watcher withdraws #1: 0.3 QOR | [8EFB…](https://explore.qore.network/qorechain-diana/tx/${"B".repeat(64)}) |`;

test("every check has a kind of chain or file; 4 and 6 read the chain (#207)", () => {
  for (let i = 1; i <= 6; i++) assert.match(CHECK_KINDS[i], /^(chain|file)$/);
  assert.equal(CHECK_KINDS[2], "chain");
  assert.equal(CHECK_KINDS[4], "chain");
  assert.equal(CHECK_KINDS[6], "chain");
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

// Row 1 uses the recorded Diana batch, creator key and anchor signature.
const anchorPath = "/qorechain/multilayer/v1/anchors/bergwacht-1";
const anchorFixture = load(new URL("./fixtures/web-verify/chain.json.gz", import.meta.url));
const anchorNetwork = createRdkClient({ network: "testnet" }).network;

function anchorClient(change) {
  const response = structuredClone(anchorFixture[anchorPath]);
  response.body.anchors = response.body.anchors.filter((a) => Number(a.layer_height) === 0);
  change?.(response);
  const rest = new RestClient(anchorNetwork.endpoints.rest, { fetch: fixtureFetch({ ...anchorFixture, [anchorPath]: response }) });
  rest.listBatches = async (id) => {
    const batch = await rest.getBatch(id, 0);
    return [batch, { ...batch, batchIndex: 3 }];
  };
  return { network: anchorNetwork, rest };
}

test("row 1 verifies the exact creator anchor and counts a same-root final batch without an anchor", async () => {
  assert.match(await checkFinalAnchors("bergwacht-1", anchorClient()), /1 verified anchor.*1 final batch.*without/);
});

test("row 1 fails if no final batch has an anchor", async () => {
  const client = anchorClient((response) => { response.body.anchors = []; });
  await assert.rejects(checkFinalAnchors("bergwacht-1", client), /no verified creator anchors/);
});

test("row 1 refuses an anchor for the right index with a different root", async () => {
  const client = anchorClient((response) => { response.body.anchors[0].state_root = "ff".repeat(32); });
  await assert.rejects(checkFinalAnchors("bergwacht-1", client), /batch 0.*root/);
});

test("row 1 refuses an invalid creator signature", async () => {
  const client = anchorClient((response) => {
    const anchor = response.body.anchors[0];
    const signature = Buffer.from(anchor.pqc_aggregate_signature, "base64");
    signature[0] ^= 1;
    anchor.pqc_aggregate_signature = signature.toString("base64");
  });
  await assert.rejects(checkFinalAnchors("bergwacht-1", client), /batch 0.*signature/);
});

test("row 1 is skipped if the anchor endpoint fails", async () => {
  const client = anchorClient((response) => { response.status = 503; });
  const result = await checkFinalAnchors("bergwacht-1", client);
  assert.equal(result.skipped, true);
  assert.match(result.detail, /NOT CHECKED/);
});

// ---- #207: rows 4 and 6 read the chain ----
const attrs = (o) => Object.entries(o).map(([key, value]) => ({ key, value: String(value) }));
const ROOT_A = Buffer.from("aa".repeat(32), "hex").toString("base64");
const fraudTx = { height: "110", txhash: "CH".padEnd(64, "1"), events: [{ type: "rdk_fraud_upheld", attributes: attrs({ rollup_id: "bergwacht-1", batch_index: 1, challenger: "qor1chal" }) }] };
const subTx = { height: "108", txhash: "SU".padEnd(64, "2"), tx: { body: { messages: [{ rollup_id: "bergwacht-1", batch_index: "1", sequencer: "qor1op", state_root: ROOT_A }] } },
  events: [{ type: "batch_submitted", attributes: attrs({ rollup_id: "bergwacht-1", batch_index: 1 }) }, { type: "rdk_inbox_consumed", attributes: attrs({ rollup_id: "bergwacht-1", batch_index: 1, inbox_start: 0, inbox_end: 7 }) }] };
const ROOT_B = Buffer.from("bb".repeat(32), "hex").toString("base64");
const resubOf = (end = 7, root = ROOT_B) => ({ height: "120", txhash: "RS".padEnd(64, "3"), tx: { body: { messages: [{ rollup_id: "bergwacht-1", batch_index: "1", sequencer: "qor1op", state_root: root }] } },
  events: [{ type: "batch_submitted", attributes: attrs({ rollup_id: "bergwacht-1", batch_index: 1 }) }, { type: "rdk_inbox_consumed", attributes: attrs({ rollup_id: "bergwacht-1", batch_index: 1, inbox_start: 0, inbox_end: end }) }] });
const FINAL = "BATCH_STATUS_FINALIZED";
const restOf = (sub = [subTx, resubOf()], fr = [fraudTx], listed = [{ batchIndex: 1, submittedAt: 120, status: FINAL }]) =>
  ({ searchTxs: async (q) => (q.startsWith("batch_submitted") ? sub : fr), listBatches: async () => listed });
const BB = "bb".repeat(32);

test("row 4: our honest root equals the accepted resubmission's root and differs from the rejected one; the challenge tx is named", async () => {
  const seen = [];
  const r = await checkRejections({ rest: restOf(), rollupId: "bergwacht-1", honestRoot: async (end) => { seen.push(end); return BB; } });
  assert.deepEqual(seen, [7]);
  assert.equal(r.length, 1);
  assert.equal(r[0].index, 1);
  assert.equal(r[0].challengeTx, fraudTx.txhash);
  assert.equal(r[0].chainRoot, "aa".repeat(32));
  assert.equal(r[0].honestRoot, BB);
  assert.equal(r[0].resubmissionTx, resubOf().txhash);
  assert.equal(r[0].challenger, "qor1chal", "#217: who proved it is reported");
});

test("row 4: a wrong replay (off-range or zeros) fails, as does a resubmission over another inbox range", async () => {
  const run = (rest, honest) => checkRejections({ rest, rollupId: "bergwacht-1", honestRoot: async () => honest });
  await assert.rejects(run(restOf(), "00".repeat(32)), /does not equal the accepted resubmission/);
  await assert.rejects(run(restOf(), "cc".repeat(32)), /does not equal the accepted resubmission/);
  await assert.rejects(run(restOf(), "aa".repeat(32)), /equals our replay|does not equal/);
  await assert.rejects(run(restOf([subTx, resubOf(8)]), BB), /no final, unrejected resubmission/);
  await assert.rejects(run(restOf([subTx]), BB), /no final, unrejected resubmission/);
  await assert.rejects(run(restOf([subTx, resubOf(7, ROOT_A)]), "aa".repeat(32)), /equals our replay/);
});

test("row 4: a rejected first resubmission is skipped; the final second one is the match", async () => {
  const mk = (h, hash, root) => ({ ...resubOf(7, root), height: String(h), txhash: hash });
  const ROOT_C = Buffer.from("cc".repeat(32), "hex").toString("base64");
  const re1 = mk(120, "R1".padEnd(64, "4"), ROOT_C), re2 = mk(130, "R2".padEnd(64, "5"), ROOT_B);
  const fraud2 = { ...fraudTx, height: "125", txhash: "CH".padEnd(64, "6") };
  const listed = [{ batchIndex: 1, submittedAt: 130, status: FINAL }];
  const r = await checkRejections({ rest: restOf([subTx, re1, re2], [fraudTx, fraud2], listed), rollupId: "bergwacht-1", honestRoot: async () => BB });
  assert.equal(r.length, 2);
  assert.equal(r[0].resubmissionTx, re2.txhash);
  assert.equal(r[1].resubmissionTx, re2.txhash);
});

test("row 4: fails when no resubmission is final (pending, rejected or not listed)", async () => {
  for (const listed of [[{ batchIndex: 1, submittedAt: 120, status: "BATCH_STATUS_SUBMITTED" }], [{ batchIndex: 1, submittedAt: 120, status: "BATCH_STATUS_REJECTED" }], [], [{ batchIndex: 1, submittedAt: 99, status: FINAL }]]) {
    await assert.rejects(checkRejections({ rest: restOf(undefined, undefined, listed), rollupId: "bergwacht-1", honestRoot: async () => BB }), /no final, unrejected resubmission/);
  }
});

test("row 4: fails when nothing was rejected or the rejected submission is not on chain", async () => {
  await assert.rejects(checkRejections({ rest: restOf([subTx], []), rollupId: "bergwacht-1", honestRoot: async () => "bb" }), /no rdk_fraud_upheld/);
  await assert.rejects(checkRejections({ rest: restOf([], [fraudTx]), rollupId: "bergwacht-1", honestRoot: async () => "bb" }), /rejected submission/);
});

function runJudgeRow5(t, { inboxUnavailable = false, unchangedControl = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bw-judge-ticket-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const keepControlValid = `
    export async function resolve(specifier, context, next) {
      if (specifier === "../src/verify-core.mjs") {
        return { url: "data:text/javascript,export const flipOneDigit = file => ({ file });", shortCircuit: true };
      }
      return next(specifier, context);
    }`;
  const auditReads = String.raw`import { register } from "node:module";
    if (${unchangedControl}) register(${JSON.stringify(`data:text/javascript,${encodeURIComponent(keepControlValid)}`)});
    const replay = globalThis.fetch;
    globalThis.fetch = (url, init) => {
      const request = decodeURIComponent(String(url));
      const proof = request.match(/posted_data\/bergwacht-1\/(22|24)$/);
      if (proof) console.error("ticket accumulator " + proof[1]);
      if (request.includes("setoff-1")) console.error("unexpected setoff-1 read");
      if (${inboxUnavailable} && request.endsWith("/posted_data/bergwacht-1/24")) {
        return Promise.resolve(new Response("{}", { status: 503 }));
      }
      return replay(url, init);
    };`;
  const { stdout, stderr } = spawnSync(process.execPath, [
    "--import", "./test/fixtures/web-verify/fetch-fixture.mjs",
    "--import", `data:text/javascript,${encodeURIComponent(auditReads)}`,
    "scripts/judge.mjs",
  ], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    encoding: "utf8",
    env: { ...process.env, FIXTURE_FILE: "test/fixtures/web-verify/chain.json.gz", FIXTURE_RECORD: "", BERGWACHT_DIR: dir, BERGWACHT_ROLLUP: "bergwacht-1" },
  });
  return { stdout: stripVTControlCharacters(stdout), stderr };
}

test("row 5: validates the same ticket with and without a flipped content key", (t) => {
  const { stdout, stderr } = runJudgeRow5(t);
  assert.doesNotMatch(stderr, /unexpected setoff-1 read/);
  // Row 4's transaction history is absent from the fixture, so only row 5 reads these proofs.
  assert.deepEqual(stderr.match(/ticket accumulator (22|24)/g), ["ticket accumulator 22", "ticket accumulator 24"], stderr);
  assert.match(stdout, /^PASS +5\. .*ticket #23 opens on chain; content key bit flip refused/m);
});

test("row 5: a failed inbox read cannot report that the changed ticket was refused", (t) => {
  const { stdout } = runJudgeRow5(t, { inboxUnavailable: true });
  assert.match(stdout, /^skipped \(offline\) 5\. .*chain unreachable; not checked/m);
  assert.doesNotMatch(stdout, /^.*5\. .*bit flip refused/m);
});

test("row 5: fails when the control passes verification", (t) => {
  const { stdout } = runJudgeRow5(t, { unchangedControl: true });
  assert.match(stdout, /^FAIL +5\. .*changed ticket still valid/m);
});

const ADDR = { operator: "qor1op", ana: "qor1ana", ben: "qor1ben", watcher: "qor1wat", auditor: "qor1aud" };
const hx = (c, n) => c.repeat(64).slice(0, 64).replace(/.$/, String(n));
const onchainMd = `| Role | Address |\n|---|---|\n${Object.entries(ADDR).map(([r, a]) => `| ${r} | \`${a}\` |`).join("\n")}\n| settler (EVM, unified) | \`qor1set\` / \`0x41\` |\n\n## Transactions\n\n| When | What | Tx |\n|---|---|---|\n` +
  [["operator → auditor 3 QOR", "A", 1], ["auditor: register key", "B", 2], ["ana pays ben 0.75 QOR", "C", 3], ["ben withdraws #0: 0.25", "D", 4], ["watcher: register key", "E", 5], ["ana links wallet", "F", 6], ["LP pays fast exit", "9", 7], ["Q-Day drill: x", "-", 0]]
    .map(([w, c, n]) => `| 2026-12-01 | ${w} | ${n ? `[${c}…](https://explore.qore.network/qorechain-diana/tx/${hx(c, n)})` : "–"} |`).join("\n");

test("parseOnchain maps role names to addresses and keeps rows that start with a role and carry a tx", () => {
  const p = parseOnchain(onchainMd);
  assert.equal(p.accounts.ana, "qor1ana");
  assert.equal(p.accounts.operator, "qor1op");
  assert.deepEqual(p.rows.map((r) => r.role), ["operator", "auditor", "ana", "ben", "watcher", "ana"]);
  assert.equal(p.rows[0].hash, hx("A", 1));
});

test("pickRows is deterministic, covers every role and returns at least 5", () => {
  const { rows } = parseOnchain(onchainMd);
  const a = pickRows(rows, 5), b = pickRows([...rows], 5);
  assert.deepEqual(a, b);
  assert.ok(a.length >= 5);
  assert.deepEqual(new Set(a.map((r) => r.role)), new Set(["operator", "auditor", "ana", "ben", "watcher"]));
  assert.equal(pickRows(rows.slice(0, 2), 5).length, 2);
});

const MSG = { operator: { "@type": "/cosmos.bank.v1beta1.MsgSend", from_address: "qor1op" }, auditor: { "@type": "/qorechain.pqc.v1.MsgRegisterKEMKey", sender: "qor1aud" },
  ana: { "@type": "/qorechain.rdk.v1.MsgPostRollupData", poster: "qor1ana" }, ben: { "@type": "/qorechain.rdk.v1.MsgExecuteWithdrawal", sender: "qor1ben" }, watcher: { "@type": "/qorechain.pqc.v1.MsgRegisterKEMKey", sender: "qor1wat" } };
const chainFetch = ({ code = 0, signer = null, status = 200 } = {}) => async (url) => {
  const h = url.split("/").pop();
  const row = parseOnchain(onchainMd).rows.find((r) => r.hash === h);
  const m = signer ? { ...MSG[row.role], ...signer } : MSG[row.role];
  return { ok: status === 200, status, json: async () => ({ tx: { body: { messages: [m] } }, tx_response: { code, txhash: h, height: "5" } }) };
};

test("row 6: every picked tx has code 0 and the named account as signer", async () => {
  const { accounts, rows } = parseOnchain(onchainMd);
  const r = await checkTxRows({ rows: pickRows(rows, 5), accounts, fetch: chainFetch(), base: "http://x" });
  assert.ok(r.checked >= 5);
});

test("row 6: a failed tx, a wrong signer, a missing tx all throw; a network error is skipped", async () => {
  const { accounts, rows } = parseOnchain(onchainMd);
  const picked = pickRows(rows, 5);
  await assert.rejects(checkTxRows({ rows: picked, accounts, fetch: chainFetch({ code: 11 }), base: "http://x" }), /code 11/);
  await assert.rejects(checkTxRows({ rows: picked, accounts, fetch: chainFetch({ signer: { from_address: "qor1evil", sender: "qor1evil", poster: "qor1evil" } }), base: "http://x" }), /not signed by/);
  await assert.rejects(checkTxRows({ rows: picked, accounts, fetch: chainFetch({ status: 404 }), base: "http://x" }), /404/);
  assert.deepEqual(await checkTxRows({ rows: picked, accounts, fetch: async () => { throw new TypeError("fetch failed"); }, base: "http://x" }), { skipped: true });
  await assert.rejects(checkTxRows({ rows: picked.slice(0, 2), accounts, fetch: chainFetch(), base: "http://x" }), /at least 5/);
});

test("row 6: only sender/poster/from_address/creator count as signer; owner, withdrawer, challenger or no field fail", async () => {
  const { accounts, rows } = parseOnchain(onchainMd);
  const picked = pickRows(rows, 5);
  const only = (extra) => async (url) => {
    const h = url.split("/").pop();
    const row = rows.find((r) => r.hash === h);
    return { ok: true, status: 200, json: async () => ({ tx: { body: { messages: [{ "@type": "/x.MsgY", ...extra(accounts[row.role]) }] } }, tx_response: { code: 0, txhash: h, height: "5" } }) };
  };
  for (const k of ["owner", "withdrawer", "challenger", "submitter", "sequencer"]) {
    await assert.rejects(checkTxRows({ rows: picked, accounts, fetch: only((a) => ({ [k]: a })), base: "http://x" }), /not signed by/, k);
  }
  await assert.rejects(checkTxRows({ rows: picked, accounts, fetch: only(() => ({})), base: "http://x" }), /not signed by/);
  for (const k of ["sender", "poster", "from_address", "creator"]) {
    assert.ok((await checkTxRows({ rows: picked, accounts, fetch: only((a) => ({ [k]: a })), base: "http://x" })).checked >= 5, k);
  }
});

// ---- #272: row 7, every batch submission carries a PQCHybridSignature ----
import { checkHybridSigned } from "../src/judge-checks.mjs";

const HS_PQC = "/qorechain.pqc.v1.PQCHybridSignature";
const HS_OP = "qor1operator", HS_WT = "qor1watcher";
const hsSig = Buffer.alloc(4627, 7).toString("base64");
const hsTx = (n, { sequencer = HS_OP, ext = [{ "@type": HS_PQC, algorithm_id: 1, pqc_signature: hsSig }], wrap = false, rollup = "bergwacht-1" } = {}) => {
  const submit = { "@type": "/qorechain.rdk.v1.MsgSubmitBatch", rollup_id: rollup, batch_index: String(n), sequencer };
  return {
    txhash: `H${n}`.padEnd(64, "0"), height: String(100 + n),
    events: [{ type: "batch_submitted", attributes: [{ key: "rollup_id", value: rollup }, { key: "batch_index", value: String(n) }] }],
    tx: { body: { messages: wrap ? [{ "@type": "/cosmos.authz.v1beta1.MsgExec", grantee: HS_WT, msgs: [submit] }] : [submit], extension_options: ext } },
  };
};
const hsRest = (txs) => ({ searchTxs: async (q) => { assert.match(q, /batch_submitted\.rollup_id='bergwacht-1'/); return txs; } });
const hsRun = (txs, extra = {}) => checkHybridSigned({ rest: hsRest(txs), rollupId: "bergwacht-1", roles: { [HS_OP]: "operator", [HS_WT]: "watcher" }, ...extra });

test("row 7: all submissions hybrid-signed, counted by submitting role", async () => {
  const r = await hsRun([hsTx(0), hsTx(1), hsTx(2, { sequencer: HS_WT }), hsTx(3, { wrap: true })]);
  assert.equal(r, "4 of 4 batch submissions hybrid-signed (operator 3, watcher 1)");
});

test("row 7: a submission without the extension (or with an empty or wrong one) fails and names the tx", async () => {
  for (const ext of [[], null, [{ "@type": "/other.Ext", pqc_signature: hsSig }], [{ "@type": HS_PQC, algorithm_id: 1, pqc_signature: "" }], [{ "@type": HS_PQC, algorithm_id: 1, pqc_signature: Buffer.alloc(2420, 7).toString("base64") }]]) {
    await assert.rejects(hsRun([hsTx(0), hsTx(1, { ext })]), /1 of 2.*H1/s);
  }
});

test("row 7: only this rollup's submissions count; none at all fails", async () => {
  assert.equal(await hsRun([hsTx(0), hsTx(5, { rollup: "other-1", ext: [] })]), "1 of 1 batch submissions hybrid-signed (operator 1)");
  await assert.rejects(hsRun([]), /no batch submission/);
});

test("row 7: an unreadable tx or a transport error is NOT CHECKED, never PASS", async () => {
  const noTx = { ...hsTx(1), tx: undefined };
  const r = await hsRun([hsTx(0), noTx]);
  assert.equal(r.skipped, true);
  assert.match(r.detail, /NOT CHECKED/);
  const down = { searchTxs: async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }); } };
  assert.equal((await checkHybridSigned({ rest: down, rollupId: "bergwacht-1", roles: {} })).skipped, true);
  await assert.rejects(checkHybridSigned({ rest: { searchTxs: async () => { throw new Error("bad query"); } }, rollupId: "bergwacht-1", roles: {} }), /bad query/);
});

test("row 7: a tx that is not hybrid-signed outranks an unreadable one", async () => {
  await assert.rejects(hsRun([hsTx(0, { ext: [] }), { ...hsTx(1), tx: undefined }]), /H0/);
});
