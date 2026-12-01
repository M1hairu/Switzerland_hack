import { test } from "node:test";
import assert from "node:assert/strict";
import { makeWithdrawPassport, checkWithdrawPassportShape, passportDigest } from "../src/withdraw-passport.mjs";

test("withdrawal passport shape + digest", () => {
  const p = makeWithdrawPassport({
    chainId: "qorechain-diana",
    rollupId: "bergwacht-x",
    batchIndex: 3,
    withdrawalsRoot: "ab".repeat(32),
    withdrawalIndex: 7,
    recipient: "qor1l9f6jnuwa6amsq6tdp7elu7vkfx0r7rk8q5lq4",
    amount: 500_000,
    proof: ["cd".repeat(32), "ef".repeat(32)],
    executeTxHash: "AA".repeat(32),
    doubleSpendRefused: true,
  });
  const s = checkWithdrawPassportShape(p);
  assert.equal(s.valid, true, JSON.stringify(s.checks));
  assert.equal(p.doubleSpendRefused, true);
  const d = passportDigest(p);
  assert.equal(d.length, 64);
  const bad = { ...p, withdrawalsRoot: "00" };
  assert.equal(checkWithdrawPassportShape(bad).valid, false);
});
