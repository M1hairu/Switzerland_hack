import { test } from "node:test";
import assert from "node:assert/strict";
import { evidenceRows, txRollups, evidenceTables, onchainMarkdown, fetchChainTimes } from "../src/evidence.mjs";

// Shape of the real log: the EVM rows were logged live; the four window/funding rows were
// back-filled later with placeholder times (:00.000Z) that lie after the deploy they enabled.
const WIN = "D60158B42D1D52A24CAB2922863AC8DED09FCD749D96E420E37D3129E7058984";
const SCOPED = "418236A333B7D7A7A3EC4AD9FA28EE0C0E9D9B37371AB39D7F2642B284D74337";
const DEPLOY = "0x707479e6a783a3f268bdc538a8bf6af2d81060ac1d19c6a9e8c8549b7d95c503";
const ATTEST = "0x439b1ce8361159aa029ff316f6f3db1f4cb0403277e8db5ad6e5da49761e5745";
const evs = [
  { t: "2026-12-01T20:03:53.522Z", kind: "evm", what: "deploy BergwachtSettlement", hash: DEPLOY },
  { t: "2026-12-01T20:04:18.691Z", kind: "evm", what: "attest setoff-1 batch 140", hash: ATTEST, gas: "750000" },
  { t: "2026-12-01T20:51:00.000Z", kind: "tx", what: "open EVM window for the deploy", hash: WIN },
  { t: "2026-12-01T20:56:00.000Z", kind: "tx", what: "open scoped EVM window", hash: SCOPED },
  { t: "2026-12-01T20:10:00.000Z", kind: "qday", results: [], balanceUntouched: true },
];
const chain = {
  [WIN]: "2026-12-01T20:03:42Z", [SCOPED]: "2026-12-01T20:04:06Z",
  [DEPLOY]: "2026-12-01T20:03:51.000Z", [ATTEST]: "2026-12-01T20:04:16.000Z",
};
const order = (rows) => rows.map((r) => r.match(/open EVM window|scoped|deploy Berg|attest|Q-Day/)[0]);

test("a window is listed before the EVM tx it made possible, by chain time", () => {
  assert.deepEqual(order(evidenceRows(evs, chain)), ["open EVM window", "deploy Berg", "scoped", "attest", "Q-Day"]);
});

test("the time shown is the chain time, not the logged one", () => {
  const rows = evidenceRows(evs, chain);
  assert.match(rows[0], /^\| 2026-12-01 20:03 \| open EVM window/);
  assert.ok(!rows.join("\n").includes("20:51"));
});

test("without chain times the logged time is used (offline fallback)", () => {
  assert.deepEqual(order(evidenceRows(evs, {})), ["deploy Berg", "attest", "Q-Day", "open EVM window", "scoped"]);
});

test("rows without a hash (drills) keep their logged time between chain-timed rows", () => {
  const rows = evidenceRows(evs, chain);
  assert.match(rows[4], /Q-Day/);
});

test("every hash survives", () => {
  const md = evidenceRows(evs, chain).join("\n");
  for (const h of [WIN, SCOPED]) assert.ok(md.includes(h.slice(0, 10)));
  for (const h of [DEPLOY, ATTEST]) assert.ok(md.includes(h.slice(0, 18)));
});

test("instants are compared, not strings: '…:51Z' and '…:51.500Z' order correctly across formats", () => {
  const a = { t: "2026-12-01T20:00:00.000Z", kind: "tx", what: "A", hash: "AAAAAAAAAAAA" };
  const b = { t: "2026-12-01T20:00:00.000Z", kind: "tx", what: "B", hash: "BBBBBBBBBBBB" };
  // as strings "…:51.500Z" < "…:51Z" ('.' < 'Z'), as instants B is later
  const rows = evidenceRows([b, a], { AAAAAAAAAAAA: "2026-12-01T20:00:51Z", BBBBBBBBBBBB: "2026-12-01T20:00:51.500Z" });
  assert.match(rows[0], /\| A \|/);
  assert.match(rows[1], /\| B \|/);
});

test("equal times keep log order (stable)", () => {
  const mk = (w) => ({ t: "2026-12-01T20:00:00.000Z", kind: "tx", what: w, hash: w.repeat(12) });
  const rows = evidenceRows([mk("X"), mk("Y"), mk("Z")], {});
  assert.deepEqual(rows.map((r) => r.match(/\| ([XYZ]) \|/)[1]), ["X", "Y", "Z"]);
});

// Review of PR #29: a row whose tx time could not be read from the chain must say so, or a
// regeneration while offline would bring the placeholder times back looking authoritative.
test("a tx row without a chain time is marked (logged); resolved and hash-less rows are not", () => {
  const partial = { [DEPLOY]: chain[DEPLOY], [ATTEST]: chain[ATTEST], [SCOPED]: chain[SCOPED] };
  const rows = evidenceRows(evs, partial);
  const win = rows.find((r) => r.includes("open EVM window"));
  assert.match(win, /^\| 2026-12-01 20:51 \(logged\) \|/);
  for (const r of rows.filter((r) => r !== win)) assert.doesNotMatch(r, /\(logged\)/);
});

test("an EVM row prints the full hash and says there is no EVM explorer (no invented link)", () => {
  const md = evidenceRows(evs, chain).join("\n");
  for (const h of [DEPLOY, ATTEST]) {
    assert.ok(md.includes(h), "full 66-char hash present");
    assert.ok(!md.includes(`${h.slice(0, 18)}…`), "no truncation");
    assert.ok(!md.includes(`](https://explore.qore.network/tx/${h}`), "no native-explorer link for an EVM hash");
  }
  assert.match(md, /no EVM explorer/i);
});

// #229: rows before createRollup sat under the "Rollup: bergwacht-1" line although the chain says
// they posted to the shared rollup setoff-1. Which rollup a tx touched is read from its messages.

test("txRollups: rollup ids named by a tx's messages, incl. inside MsgExec; none for a bank send", () => {
  const tx = (messages) => ({ tx: { body: { messages } } });
  assert.deepEqual(txRollups(tx([{ "@type": "/qorechain.rdk.v1.MsgDepositToRollup", rollup_id: "setoff-1" }])), ["setoff-1"]);
  assert.deepEqual(txRollups(tx([
    { "@type": "/cosmos.authz.v1beta1.MsgExec", msgs: [{ "@type": "/qorechain.rdk.v1.MsgSubmitBatch", rollup_id: "bergwacht-1" }] },
    { "@type": "/qorechain.rdk.v1.MsgChallengeBatch", rollup_id: "bergwacht-1" },
  ])), ["bergwacht-1"]);
  assert.deepEqual(txRollups(tx([{ "@type": "/cosmos.authz.v1beta1.MsgExec", msgs: [{ "@type": "/qorechain.rdk.v1.MsgSubmitBatch", rollup_id: "r-inner" }] }])), ["r-inner"]);
  assert.deepEqual(txRollups(tx([{ "@type": "/cosmos.bank.v1beta1.MsgSend", from_address: "a" }])), []);
  assert.deepEqual(txRollups({}), []);
});

const H = (c) => c.repeat(64);
const runEvs = [
  { t: "2026-12-01T19:27:00Z", kind: "tx", what: "operator → ana 3 QOR (fees)", hash: H("1") },
  { t: "2026-12-01T19:50:00Z", kind: "tx", what: "deposit 3 QOR for ana", hash: H("2") },
  { t: "2026-12-01T20:07:00Z", kind: "tx", what: "LP pays fast exit 0.2985 QOR (withdrawal #114)", hash: H("3") },
  { t: "2026-12-01T20:14:00Z", kind: "tx", what: "createRollup: optimistic, qledger-v1", hash: H("4") },
  { t: "2026-12-01T20:15:00Z", kind: "tx", what: "deposit 5 QOR for ana", hash: H("5") },
  { t: "2026-12-01T20:16:00Z", kind: "qday", results: [], balanceUntouched: true },
];
const runRollups = { [H("1")]: [], [H("2")]: ["setoff-1"], [H("3")]: [], [H("4")]: ["bergwacht-1"], [H("5")]: ["bergwacht-1"] };

test("evidenceTables: rows before createRollup get their own heading naming the chain's rollups", () => {
  const md = evidenceTables(runEvs, {}, runRollups, "bergwacht-1");
  const before = md.indexOf("### Before `bergwacht-1` was created");
  const own = md.indexOf("### `bergwacht-1`");
  assert.ok(before >= 0 && own > before, md);
  const pre = md.slice(before, own), post = md.slice(own);
  assert.match(pre, /`setoff-1`/, "the intro names the rollup the chain says these txs posted to");
  const intro = pre.slice(pre.indexOf("\n"), pre.indexOf("| When")); // the paragraph, without the heading
  assert.ok(!intro.includes("bergwacht-1`"), "the intro names only the rollups of its own rows");
  assert.ok(pre.includes("withdrawal #114") && pre.includes("deposit 3 QOR"));
  assert.ok(!post.includes("withdrawal #114"));
  assert.ok(!pre.includes("createRollup"), "the createRollup row opens our section, not the one before");
  assert.ok(post.includes("createRollup") && post.includes("deposit 5 QOR"));
});

test("evidenceTables: a Rollup column from the chain, – when the tx names none", () => {
  const md = evidenceTables(runEvs, {}, runRollups, "bergwacht-1");
  assert.equal((md.match(/^\| When \(UTC\) \| What \| Tx \| Rollup \(on chain\) \|$/gm) ?? []).length, 2);
  const row = (s) => md.split("\n").find((l) => l.includes(s));
  assert.match(row("deposit 3 QOR"), /\| `setoff-1` \|$/);
  assert.match(row("withdrawal #114"), /\| – \|$/);
  assert.match(row("deposit 5 QOR"), /\| `bergwacht-1` \|$/);
  assert.match(row("Q-Day"), /\| – \| – \|$/);
});

test("evidenceTables: no createRollup in the log (shared host) → one table, no sub-heading", () => {
  const md = evidenceTables(runEvs.filter((e) => !e.what?.startsWith("createRollup")), {}, runRollups, "setoff-1");
  assert.ok(!md.includes("###"));
  assert.equal((md.match(/^\| When/gm) ?? []).length, 1);
});

test("onchainMarkdown: 'Verify yourself' works with no keys (status, empty key dir), never watch", () => {
  const md = onchainMarkdown({ rollupId: "bergwacht-1", accounts: ["| ana | `qor1x` |"], tables: "TABLES" });
  const verify = md.slice(md.indexOf("## Verify yourself"));
  assert.ok(!/\bwatch\b/.test(verify), verify);
  assert.match(verify, /BERGWACHT_DIR=\$\(mktemp -d\) BERGWACHT_ROLLUP=bergwacht-1 node bin\/bergwacht\.mjs status/);
  assert.ok(md.includes("TABLES") && md.includes("| ana | `qor1x` |"));
});

test("evidenceTables: a native tx not read from the chain says so, not – (which means 'names no rollup')", () => {
  const md = evidenceTables(runEvs, {}, { [H("4")]: ["bergwacht-1"] }, "bergwacht-1");
  assert.match(md.split("\n").find((l) => l.includes("deposit 3 QOR")), /\| not read \|$/);
  const evm = evidenceTables([{ t: "2026-12-01T20:03:00Z", kind: "evm", what: "deploy", hash: DEPLOY }], {}, {}, "x");
  assert.match(evm.split("\n").find((l) => l.includes("deploy")), /\| – \|$/);
});

// Review of PR #232: a REST answer without a tx (pruned or unknown hash) is "not read", not "names none".
test("fetchChainTimes: rollups only for txs the chain returned; an error answer leaves the hash unread", async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (url) => ({ json: async () => url.endsWith(H("a"))
    ? { tx_response: { timestamp: "2026-12-01T19:50:01Z" }, tx: { body: { messages: [{ rollup_id: "setoff-1" }] } } }
    : { code: 5, message: "tx not found" } });
  const rollups = {};
  const times = await fetchChainTimes([H("a"), H("b")], { rest: "http://x", evm: async () => undefined, rollups });
  assert.deepEqual(rollups, { [H("a")]: ["setoff-1"] });
  assert.deepEqual(Object.keys(times), [H("a")]);
});

test("#261 onchainMarkdown: a hand-written fast-exit section survives regeneration, before 'Verify yourself'", () => {
  const md = onchainMarkdown({ rollupId: "bergwacht-1", accounts: [], tables: "TABLES", extra: "## Fast exits\n\nROW-F805" });
  assert.ok(md.includes("## Fast exits\n\nROW-F805"));
  assert.ok(md.indexOf("ROW-F805") < md.indexOf("## Verify yourself"));
  assert.ok(md.indexOf("TABLES") < md.indexOf("ROW-F805"));
});

test("fraud-upheld rows label every challenger as a watchtower not run by us, never by team (#263, #301)", () => {
  const row = (challenger) => evidenceRows([{ t: "2026-12-01T20:17:16Z", kind: "fraud-upheld", index: 1, submittedAt: 10, height: 12, hash: "AB".repeat(32), challenger }])[0];
  assert.match(row("qor1ua2dl0nuf3qxr5yfhr3x9ah5cdh9vw7qczvdj5"), /challenger qor1ua2d…7qczvdj5 \(a watchtower not run by us\)/);
  assert.match(row("qor1unknownunknownunknownunknownunknownunk"), /\(a watchtower not run by us\)/);
  for (const a of ["qor1ua2dl0nuf3qxr5yfhr3x9ah5cdh9vw7qczvdj5", "qor1ratyegj6gxuvdaqjzh7f7x2ufs5f5rgmpu79vw", "qor1v5npuskzymj2xsjk7hc5ft3w5c7mtwhyzv8fwp"]) {
    assert.doesNotMatch(row(a), /wicketgate|team/i);
  }
});
