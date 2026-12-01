import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { feeWei, WEI_PER_UQOR, EXIT_DOMAIN } from "../src/exit-vault.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("feeWei matches vault bps math", () => {
  const { amount, fee, pay } = feeWei(1_000_000n, 50); // 1 QOR, 0.5%
  assert.equal(amount, 1_000_000n * WEI_PER_UQOR);
  assert.equal(fee, amount / 200n);
  assert.equal(pay, amount - fee);
});

test("production exit vault has pqcVerify; classical exit twin pays with ecrecover", () => {
  const vault = readFileSync(path.join(ROOT, "contracts", "BergwachtExitVault.sol"), "utf8");
  const twin = readFileSync(path.join(ROOT, "contracts", "demo", "ClassicalExit.sol"), "utf8");
  assert.match(vault, /pqcVerify/);
  assert.match(vault, /CREATE2|create2|salt/i);
  assert.equal(/\becrecover\b/.test(vault), false);
  assert.match(twin, /ecrecover/);
  assert.equal(/\bpqcVerify\b/.test(twin), false);
  assert.match(vault, new RegExp(EXIT_DOMAIN.replace(/\//g, "\\/")));
});

test("compiled artifacts exist for vault + classical exit", () => {
  for (const n of ["BergwachtExitVault", "BergwachtExitAddress", "ClassicalExit"]) {
    assert.ok(existsSync(path.join(ROOT, "contracts", "out", `${n}.json`)), n);
  }
});
