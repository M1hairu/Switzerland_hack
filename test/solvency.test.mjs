import test from "node:test";
import assert from "node:assert/strict";
import { QLEDGER_WITHDRAWAL_COUNTER_ID } from "@qorechain/rdk";
import { checkSolvency } from "../src/solvency.mjs";

// escrow = what the chain says the rollup still holds of user deposits (deposit_pool, uqor)
const accts = (...b) => b.map((balance, i) => ({ id: String(i), balance: BigInt(balance), nonce: 0n }));

test("solvent: escrow above balances plus unpaid withdrawals", () => {
  const s = checkSolvency({ escrow: 7_000_000n, accounts: accts(3_700_000, 2_750_000), withdrawals: [{ index: "0", amount: 300_000n }], paid: new Set() });
  assert.equal(s.liabilities, 6_750_000n);
  assert.equal(s.margin, 250_000n);
  assert.equal(s.ok, true);
});

test("exactly solvent: escrow equals liabilities", () => {
  const s = checkSolvency({ escrow: 6_450_000n, accounts: accts(3_700_000, 2_750_000), withdrawals: [], paid: new Set() });
  assert.equal(s.margin, 0n);
  assert.equal(s.ok, true);
});

test("T17: short by one uqor is a solvency breach", () => {
  const s = checkSolvency({ escrow: 6_449_999n, accounts: accts(3_700_000, 2_750_000), withdrawals: [], paid: new Set() });
  assert.equal(s.margin, -1n);
  assert.equal(s.ok, false);
});

test("a paid-out withdrawal is not counted twice", () => {
  // deposits 7 QOR, withdrawals #0 0.25 and #1 0.3 paid out: escrow 6.45 = balances 6.45
  const withdrawals = [{ index: "0", amount: 250_000n }, { index: "1", amount: 300_000n }];
  const s = checkSolvency({ escrow: 6_450_000n, accounts: accts(3_700_000, 2_750_000), withdrawals, paid: new Set(["0", "1"]) });
  assert.equal(s.unpaid, 0n);
  assert.equal(s.liabilities, 6_450_000n);
  assert.equal(s.ok, true);
  // only #1 paid: #0 is still owed, so the same escrow no longer covers it
  const t = checkSolvency({ escrow: 6_450_000n, accounts: accts(3_700_000, 2_750_000), withdrawals, paid: new Set(["1"]) });
  assert.equal(t.unpaid, 250_000n);
  assert.equal(t.ok, false);
});

test("paid indices compare as strings, numbers and bigints alike", () => {
  const s = checkSolvency({ escrow: 0n, accounts: [], withdrawals: [{ index: 3n, amount: 5n }], paid: new Set(["3"]) });
  assert.equal(s.unpaid, 0n);
});

test("empty rollup is solvent", () => {
  assert.equal(checkSolvency({ escrow: 0n, accounts: [], withdrawals: [], paid: new Set() }).ok, true);
});

test("the ledger's withdrawal counter pseudo-account is not money", () => {
  // qledger-v1 keeps "withdrawals created so far" as the balance of a reserved account id
  const counter = { id: QLEDGER_WITHDRAWAL_COUNTER_ID, balance: 2n, nonce: 0n };
  const real = { id: new Uint8Array(32).fill(7), balance: 6_450_000n, nonce: 1n };
  const s = checkSolvency({ escrow: 6_450_000n, accounts: [real, counter], withdrawals: [], paid: new Set() });
  assert.equal(s.balances, 6_450_000n);
  assert.equal(s.ok, true);
});

// ---- rollupSolvency wiring, with a fake chain and a fake replayer ----
import { rollupSolvency, solvencyLine } from "../src/solvency.mjs";

const A = (...b) => ({ accounts: () => accts(...b) });
// pool 111 = pv balances 100 + batched unpaid withdrawal 10 + unbatched withdrawal 1; a paid one (#9) and
// decoys (escrow_balance, tip ledger) must not matter
const fakes = (pools) => {
  let reads = 0;
  const rest = { get: async () => ({ rollup: { deposit_pool: pools[Math.min(reads++, pools.length - 1)], escrow_balance: "9999" } }) };
  const rp = {
    tip: { ledger: A(999), withdrawals: { 0: [{ index: "7", amount: "10" }, { index: "9", amount: "50" }] } },
    sync: async () => rp.tip,
    preview: async () => ({ ledger: A(100), withdrawals: [{ index: 8n, amount: 1n }] }),
  };
  return { rest, rp, reads: () => reads };
};
const paidOut = async () => new Set(["9"]);
const noWait = { wait: async () => {} };

test("rollupSolvency reads deposit_pool, the replayed balances and every unpaid withdrawal", async () => {
  const { rest, rp } = fakes(["111"]);
  const s = await rollupSolvency(rest, rp, "r", paidOut, noWait);
  assert.deepEqual([s.escrow, s.balances, s.unpaid, s.liabilities, s.ok], [111n, 100n, 11n, 111n, true]);
});

test("a breach caused by reads at different heights is re-checked and not reported", async () => {
  const { rest, rp, reads } = fakes(["110", "111"]);
  assert.equal((await rollupSolvency(rest, rp, "r", paidOut, noWait)).ok, true);
  assert.equal(reads(), 2);
});

test("a breach that survives the re-check is reported", async () => {
  const { rest, rp } = fakes(["110", "110"]);
  const s = await rollupSolvency(rest, rp, "r", paidOut, noWait);
  assert.equal(s.ok, false);
  assert.equal(s.margin, -1n);
});

test("a node without deposit_pool is unknown, not a breach", async () => {
  const { rp } = fakes(["111"]);
  const rest = { get: async () => ({ rollup: { escrow_balance: "9999" } }) };
  const s = await rollupSolvency(rest, rp, "r", paidOut, noWait);
  assert.equal(s.unknown, true);
  assert.match(solvencyLine(s), /unknown/);
});

test("the re-check waits about two blocks (4 s) first", async () => {
  const { rest, rp } = fakes(["110", "111"]);
  const waited = [];
  await rollupSolvency(rest, rp, "r", paidOut, { wait: async (ms) => waited.push(ms) });
  assert.deepEqual(waited, [4000]);
});
