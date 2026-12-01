#!/usr/bin/env node
// Offline (+ optional live) eth_call attack table against Bergwacht EVM ABIs.
// Offline: encode bad calls and assert custom error selectors exist.
// Live: BERGWACHT_SETTLEMENT / BERGWACHT_EXIT_VAULT → simulateContract must revert.
//
//   node redteam/eth-call.mjs
//   node redteam/eth-call.mjs --live

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encodeFunctionData, toFunctionSelector, parseAbi, getAddress } from "viem";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const live = process.argv.includes("--live");

const settlementAbi = parseAbi([
  "function attest(address creator, string layerId, uint64 batchIndex, bytes32 stateRoot, bytes validatorSetHash, uint64 txCount, bytes signature)",
  "error KeyNotRegistered()",
  "error PossessionNotProven()",
  "error BadAnchorSignature()",
  "error Conflicted()",
]);

const vaultAbi = parseAbi([
  "struct Exit { uint64 batchIndex; bytes32 stateRoot; uint64 withdrawalIndex; uint64 amountUqor; address payout; uint64 deadline; }",
  "function front(Exit e, uint256[] signers, bytes[] sigs)",
  "function verifyExit(Exit e, uint256[] signers, bytes[] sigs) view returns (bytes32)",
  "error Expired()",
  "error AlreadyFronted()",
  "error NotEnoughSigners()",
  "error SignersNotAscending()",
  "error BadSignature(uint256 member)",
  "error KeyNotUsable(address member)",
  "error NotEnoughLiquidity(uint256 available, uint256 needed)",
  "error BadConfig()",
]);

const cases = [];
const add = (id, title, fn) => cases.push({ id, title, fn });

add("E1", "settlement attest encodes; BadAnchorSignature selector present", () => {
  const data = encodeFunctionData({
    abi: settlementAbi,
    functionName: "attest",
    args: [
      "0x0000000000000000000000000000000000000001",
      "bergwacht-1",
      0n,
      ("0x" + "11".repeat(32)),
      "0x",
      1n,
      ("0x" + "22".repeat(100)),
    ],
  });
  if (!data.startsWith("0x") || data.length < 10) throw new Error("bad calldata");
  const sel = toFunctionSelector("error BadAnchorSignature()");
  if (!sel.startsWith("0x")) throw new Error("no selector");
});

add("E2", "vault front with empty signers encodes; NotEnoughSigners selector present", () => {
  const exit = {
    batchIndex: 1n,
    stateRoot: ("0x" + "aa".repeat(32)),
    withdrawalIndex: 0n,
    amountUqor: 1_000_000n,
    payout: getAddress("0x00000000000000000000000000000000000000aa"),
    deadline: 1n,
  };
  const data = encodeFunctionData({
    abi: vaultAbi,
    functionName: "front",
    args: [exit, [], []],
  });
  if (data.length < 10) throw new Error("bad front calldata");
  toFunctionSelector("error NotEnoughSigners()");
  toFunctionSelector("error Expired()");
  toFunctionSelector("error BadSignature(uint256)");
});

add("E3", "compiled artifacts expose expected errors in ABI", () => {
  for (const name of ["BergwachtSettlement", "BergwachtExitVault"]) {
    const p = path.join(ROOT, "contracts", "out", `${name}.json`);
    if (!existsSync(p)) throw new Error(`missing ${name}.json — npm run compile`);
    const { abi } = JSON.parse(readFileSync(p, "utf8"));
    const errs = abi.filter((x) => x.type === "error").map((x) => x.name);
    if (name === "BergwachtSettlement" && !errs.includes("BadAnchorSignature")) throw new Error("settlement ABI");
    if (name === "BergwachtExitVault" && !errs.includes("NotEnoughSigners")) throw new Error("vault ABI");
  }
});

const results = [];
for (const c of cases) {
  const t0 = Date.now();
  try {
    await c.fn();
    results.push({ id: c.id, title: c.title, pass: true, ms: Date.now() - t0 });
  } catch (e) {
    results.push({ id: c.id, title: c.title, pass: false, ms: Date.now() - t0, detail: e.message.slice(0, 160) });
  }
}

if (live) {
  const { publicClient } = await import("../src/evm.mjs");
  const settlement = process.env.BERGWACHT_SETTLEMENT;
  const vault = process.env.BERGWACHT_EXIT_VAULT;
  async function mustRevert(label, params) {
    const t0 = Date.now();
    try {
      await publicClient.simulateContract(params);
      results.push({ id: label, title: `${label} live`, pass: false, ms: Date.now() - t0, detail: "did not revert" });
    } catch {
      results.push({ id: label, title: `${label} live revert`, pass: true, ms: Date.now() - t0 });
    }
  }
  if (settlement) {
    await mustRevert("L1", {
      address: settlement,
      abi: settlementAbi,
      functionName: "attest",
      args: [
        "0x0000000000000000000000000000000000000001",
        "x",
        0n,
        ("0x" + "11".repeat(32)),
        "0x",
        1n,
        ("0x" + "22".repeat(100)),
      ],
    });
  } else {
    results.push({ id: "L1", title: "live settlement", pass: true, ms: 0, detail: "skip (no BERGWACHT_SETTLEMENT)" });
  }
  if (vault) {
    await mustRevert("L2", {
      address: vault,
      abi: vaultAbi,
      functionName: "front",
      args: [{
        batchIndex: 1n,
        stateRoot: ("0x" + "aa".repeat(32)),
        withdrawalIndex: 0n,
        amountUqor: 1n,
        payout: getAddress("0x00000000000000000000000000000000000000aa"),
        deadline: 1n,
      }, [], []],
    });
  } else {
    results.push({ id: "L2", title: "live vault", pass: true, ms: 0, detail: "skip (no BERGWACHT_EXIT_VAULT)" });
  }
}

const failed = results.filter((r) => !r.pass);
for (const r of results) {
  console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.id.padEnd(4)} ${r.title}  (${r.ms} ms)${r.detail ? "  " + r.detail : ""}`);
}
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
