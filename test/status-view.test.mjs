import { test } from "node:test";
import assert from "node:assert/strict";
import { balanceLines } from "../src/status-view.mjs";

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

test("local role whose account is not on the ledger is skipped, not a crash", () => {
  const l = balanceLines({ accounts: [acct(2, 4n)], links: new Map(), locals: [{ role: "ana", accountId: hex(1), address: "a" }], ...fmt });
  assert.equal(l.length, 1);
  assert.match(l[0], /4 qor/);
});
