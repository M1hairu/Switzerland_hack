import test from "node:test";
import assert from "node:assert/strict";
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

test("short by one uqor is a breach", () => {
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
