import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function sumLiabilities(rows) {
  const { sumLiabilities: sum } = await import("../src/liabilities.mjs");
  return sum(rows);
}

test("three honest witnesses sum; a bad proof is excluded", async () => {
  const total = await sumLiabilities([
    { account: "ana", balance: 1_000_000n, proofOk: true },
    { account: "ben", balance: 2_500_000n, proofOk: true },
    { account: "cal", balance: 750_000n, proofOk: true },
    { account: "eve", balance: 9_000_000n, proofOk: false },
  ]);
  assert.equal(total, 4_250_000n);
  assert.equal(await sumLiabilities([]), 0n);
  assert.equal(await sumLiabilities([{ account: "eve", balance: 9n, proofOk: false }]), 0n);
});

test("balances sum as bigint past Number.MAX_SAFE_INTEGER", async () => {
  const total = await sumLiabilities([
    { account: "ana", balance: (1n << 80n) + 5n, proofOk: true },
    { account: "ben", balance: 7n, proofOk: true },
  ]);
  assert.equal(total, (1n << 80n) + 12n);
});

test("a negative balance throws", async () => {
  await assert.rejects(() => sumLiabilities([{ account: "ana", balance: -1n, proofOk: true }]), /negative balance/);
  await assert.rejects(() => sumLiabilities([{ account: "eve", balance: -1n, proofOk: false }]), /negative balance/);
});

test("sumLiabilities calls verifyAccount and reverts the whole call on a bad proof", () => {
  const src = readFileSync(path.join(ROOT, "contracts", "BergwachtSettlement.sol"), "utf8");
  const start = src.indexOf("function sumLiabilities");
  assert.ok(start >= 0, "sumLiabilities missing");
  const next = src.indexOf("\n    function ", start + 1);
  const body = src.slice(start, next === -1 ? undefined : next);
  assert.match(body, /settled\[/);
  assert.match(body, /require\s*\(\s*verifyAccount\s*\(/);
});

test("README under the EVM section says the contract can sum verified balances", () => {
  const readme = readFileSync(path.join(ROOT, "README.md"), "utf8");
  const at = readme.indexOf("the EVM side");
  assert.ok(at >= 0, "EVM section missing");
  assert.match(readme.slice(at, at + 900), /The contract can sum several verified balances\./);
});
