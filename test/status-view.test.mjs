import { test } from "node:test";
import assert from "node:assert/strict";
import { QLEDGER_WITHDRAWAL_COUNTER_ID } from "@qorechain/rdk";
import { checkSolvency } from "../src/solvency.mjs";
import { balanceLines, statusBatches } from "../src/status-view.mjs";

const id = (n) => new Uint8Array(32).fill(n);
const hex = (n) => Buffer.from(id(n)).toString("hex");
const acct = (n, balance, nonce = 0n) => ({ id: id(n), balance, nonce });
const fmt = { qor: (v) => `${v} qor`, linked: (s) => s, unlinked: (s) => s };

test("empty ledger, no local keys → exactly one explanatory line", () => {
  const l = balanceLines({ accounts: [], links: new Map(), locals: [], ...fmt });
  assert.equal(l.length, 1);
  assert.match(l[0], /no L2 accounts/i);
});

test("ledger has accounts but no local keys → one line per account, never empty", () => {
  const l = balanceLines({ accounts: [acct(1, 500n, 2n), acct(2, 7n)], links: new Map(), locals: [], ...fmt });
  assert.equal(l.length, 2);
  assert.match(l[0], /500 qor/);
  assert.match(l[0], /nonce 2/);
  assert.ok(l[0].includes(hex(1).slice(0, 8)), "short account id as label");
});

test("local role labels the account and shows link state; others follow", () => {
  const locals = [{ role: "ana", accountId: hex(1), address: "qor1ana" }];
  const links = new Map([[hex(1), "qor1ana"]]);
  const l = balanceLines({ accounts: [acct(2, 9n), acct(1, 100n)], links, locals, ...fmt });
  assert.equal(l.length, 2);
  assert.match(l[0], /^ {4}ana {3}\s+100 qor {2}nonce 0 {2}wallet linked$/);
  assert.match(l[1], /9 qor/);
});

test("unlinked local role says to link", () => {
  const l = balanceLines({ accounts: [acct(1, 1n)], links: new Map(), locals: [{ role: "ana", accountId: hex(1), address: "a" }], ...fmt });
  assert.match(l[0], /not linked: bergwacht link/);
});

test("foreign account linked to a wallet shows the short address", () => {
  const links = new Map([[hex(3), "qor1abcdefghijklmnopqrstuvwxyz0123456789"]]);
  const [l] = balanceLines({ accounts: [acct(3, 1n)], links, locals: [], ...fmt });
  assert.match(l, /qor1abcd/);
});

test("local role with keys but no ledger entry prints 0 and the link hint", () => {
  const l = balanceLines({ accounts: [acct(2, 4n)], links: new Map(), locals: [{ role: "ana", accountId: hex(1), address: "a" }], ...fmt });
  assert.equal(l.length, 2);
  assert.match(l[0], /^ {4}ana\s+0 qor {2}nonce 0 {2}not linked: bergwacht link$/);
  assert.match(l[1], /4 qor/);
});

test("withdrawal counter account is not a balance; printed sum equals solvency balances", () => {
  const accounts = [acct(1, 500n), acct(2, 7n), { id: QLEDGER_WITHDRAWAL_COUNTER_ID, balance: 2n, nonce: 0n }];
  const lines = balanceLines({ accounts, links: new Map(), locals: [{ role: "ana", accountId: hex(1), address: "a" }], ...fmt, qor: (v) => `<${v}>` });
  assert.equal(lines.length, 2);
  const sum = lines.reduce((s, l) => s + BigInt(l.match(/<(\d+)>/)[1]), 0n);
  assert.equal(sum, checkSolvency({ escrow: 507n, accounts, withdrawals: [], paid: new Set() }).balances);
});

test("only the counter on the ledger → the one explanatory line", () => {
  const l = balanceLines({ accounts: [{ id: QLEDGER_WITHDRAWAL_COUNTER_ID, balance: 2n, nonce: 0n }], links: new Map(), locals: [], ...fmt });
  assert.equal(l.length, 1);
  assert.match(l[0], /no L2 accounts/i);
});

test("columns align when a short id is wider than a role name", () => {
  const lines = balanceLines({ accounts: [acct(1, 5n), acct(2, 6n)], links: new Map(), locals: [{ role: "ana", accountId: hex(1), address: "a" }], ...fmt, qor: (v) => `${v}Q` });
  const cols = lines.map((l) => l.indexOf("Q") - 0);
  assert.equal(new Set(cols).size, 1);
});

// #229: README promises "batches 0…N"; the old `.slice(-8)` dropped batch 0 once there were 9.
const batch = (i, inboxEnd = i + 1, submittedAt = 100 + i) => ({ batchIndex: i, inboxEnd, submittedAt });

test("own rollup: every batch is shown, 0…N in submission order, none hidden", () => {
  const all = [8, 3, 0, 12, 1, 2, 4, 5, 6, 7, 9, 10, 11].map((i) => batch(i));
  const { show, hidden } = statusBatches(all, { shared: false, sinceSeq: 0 });
  assert.deepEqual(show.map((b) => b.batchIndex), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.equal(hidden, 0);
});

test("own rollup: sinceSeq does not filter (it only means something on a shared host)", () => {
  const { show } = statusBatches([batch(0, 3), batch(1, 6)], { shared: false, sinceSeq: 5 });
  assert.deepEqual(show.map((b) => b.batchIndex), [0, 1]);
});

test("shared rollup: only batches reaching our posts, the last 8, and how many were left out", () => {
  const all = Array.from({ length: 30 }, (_, i) => batch(i, (i + 1) * 10));
  const { show, hidden } = statusBatches(all, { shared: true, sinceSeq: 95 }); // batches 9…29 reach past #95
  assert.deepEqual(show.map((b) => b.batchIndex), [22, 23, 24, 25, 26, 27, 28, 29]);
  assert.equal(hidden, 21 - 8);
});

test("shared rollup: a batch ending exactly at sinceSeq holds none of our posts", () => {
  const { show } = statusBatches([batch(0, 5), batch(1, 6)], { shared: true, sinceSeq: 5 });
  assert.deepEqual(show.map((b) => b.batchIndex), [1]);
});

test("no batches → nothing shown, nothing hidden", () => {
  assert.deepEqual(statusBatches([], { shared: false, sinceSeq: 0 }), { show: [], hidden: 0 });
});
