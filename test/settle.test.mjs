import { test } from "node:test";
import assert from "node:assert/strict";
import { assertFinal } from "../src/settle.mjs";

const B = (batchIndex, status) => ({ batchIndex, status });

test("a final batch passes", () => {
  assert.doesNotThrow(() => assertFinal(3, B(3, "BATCH_STATUS_FINALIZED")));
  assert.doesNotThrow(() => assertFinal(3, B(3, "final")));
});

test("a batch still in its challenge window is refused", () => {
  assert.throws(() => assertFinal(3, B(3, "BATCH_STATUS_SUBMITTED")), /not final/);
});

test("a rejected batch is refused", () => {
  assert.throws(() => assertFinal(3, B(3, "BATCH_STATUS_REJECTED")), /not final|rejected/);
});

test("a batch the chain does not have is refused", () => {
  assert.throws(() => assertFinal(9, null), /no batch 9/);
  assert.throws(() => assertFinal(9, undefined), /no batch 9/);
});

test("a record for another batch index is refused", () => {
  assert.throws(() => assertFinal(3, B(4, "final")), /batch 4.*3|mismatch/);
});

test("a missing status is refused", () => {
  assert.throws(() => assertFinal(3, { batchIndex: 3 }), /not final/);
});

test("a status that names both rejection and finality is still refused", () => {
  assert.throws(() => assertFinal(3, B(3, "BATCH_STATUS_REJECTED_FINAL")), /not final/);
});

// Live strings, as the testnet sends them (GET /qorechain/rdk/v1/batch/bergwacht-1/{0,1}, checked in review of PR #28).
test("live statuses: 'finalized' passes, 'submitted' is refused", () => {
  assert.doesNotThrow(() => assertFinal(0, B(0, "finalized")));
  assert.throws(() => assertFinal(1, B(1, "submitted")), /not final/);
});

// ---- check-settlement (#38): read-only eth_call proof, offline with a mocked client ----
import { attestArgs, flipBit, contractFromOnchain, checkSettlement } from "../src/settle.mjs";

const ROOT = "ab".repeat(31) + "10";
const RECEIPT = { layerId: "bergwacht-1", layerHeight: 0, stateRoot: ROOT, validatorSetHash: "cd".repeat(32), transactionCount: 4, pqcSignature: "ee".repeat(8) };
const CREATOR = "0x" + "11".repeat(20);

test("attestArgs builds the contract call from the real anchor", () => {
  const a = attestArgs(RECEIPT, CREATOR);
  assert.deepEqual(a, [CREATOR, "bergwacht-1", 0n, `0x${ROOT}`, `0x${"cd".repeat(32)}`, 4n, `0x${"ee".repeat(8)}`]);
});

test("flipBit changes exactly one bit of the root and is its own inverse", () => {
  const f = flipBit(`0x${ROOT}`);
  assert.notEqual(f, `0x${ROOT}`);
  assert.equal(f.length, ROOT.length + 2);
  const diff = BigInt(f) ^ BigInt(`0x${ROOT}`);
  assert.equal(diff.toString(2).replace(/0/g, "").length, 1);
  assert.equal(flipBit(f), `0x${ROOT}`);
});

test("contractFromOnchain reads the deployed address out of evidence/ONCHAIN.md", () => {
  const md = "BergwachtSettlement (EVM): `0x6feb4dbd8862cf19fae74cd4c77598631e243dea`, deploy tx `0x" + "07".repeat(32) + "`.";
  assert.equal(contractFromOnchain(md), "0x6feb4dbd8862cf19fae74cd4c77598631e243dea");
  assert.equal(contractFromOnchain("nothing here"), null);
});

const revert = (name) => Object.assign(new Error("reverted"), { shortMessage: `reverted: ${name}`, cause: { data: { errorName: name } } });
function mock({ stored = `0x${ROOT}`, acceptReal = true, forgedError = revert("BadAnchorSignature") } = {}) {
  const calls = [];
  return {
    calls,
    async simulateContract(req) {
      calls.push(req);
      if (req.args[3] === `0x${ROOT}`) { if (!acceptReal) throw revert("BadAnchorSignature"); return { result: undefined }; }
      if (forgedError) throw forgedError;
      return { result: undefined };
    },
    async readContract(req) { calls.push(req); return [stored, 4n, 7n]; },
  };
}
const run = (client) => checkSettlement({ client, address: "0xC0", abi: [], from: "0x" + "00".repeat(20), args: attestArgs(RECEIPT, CREATOR) });

test("T16: real anchor accepted, forged root reverts BadAnchorSignature, stored root matches", async () => {
  const client = mock();
  const r = await run(client);
  assert.equal(r.accepted, true);
  assert.equal(r.forgedReverted, true);
  assert.equal(r.forgedError, "BadAnchorSignature");
  assert.equal(r.storedRoot, `0x${ROOT}`);
  assert.equal(r.storedMatches, true);
  const sims = client.calls.filter((c) => c.functionName === "attest");
  assert.equal(sims.length, 2);
  assert.equal(sims[1].args[3], flipBit(`0x${ROOT}`));
  assert.ok(sims.every((s) => s.account === "0x" + "00".repeat(20)));
});

test("checkSettlement: a forged root that is accepted is reported, not hidden", async () => {
  const r = await run(mock({ forgedError: null }));
  assert.equal(r.forgedReverted, false);
});

test("checkSettlement: a revert for another reason is not counted as the expected one", async () => {
  const r = await run(mock({ forgedError: revert("KeyNotRegistered") }));
  assert.equal(r.forgedError, "KeyNotRegistered");
  assert.equal(r.forgedRevertedAsExpected, false);
});

test("checkSettlement: a stored root that differs is a mismatch; nothing stored is null", async () => {
  assert.equal((await run(mock({ stored: `0x${"00".repeat(32)}` }))).storedMatches, false);
  const none = await run(mock({ stored: `0x${"00".repeat(32)}` }));
  assert.equal(none.stored, false);
});

test("checkSettlement: a NON-zero stored root that differs is a mismatch; an equal one matches", async () => {
  const other = `0x${"ab".repeat(31)}11`;
  const d = await run(mock({ stored: other }));
  assert.equal(d.stored, true);
  assert.equal(d.storedMatches, false);
  const e = await run(mock({ stored: `0x${ROOT.toUpperCase()}` }));
  assert.equal(e.storedMatches, true);
});

test("checkSettlement: a real anchor the contract refuses is accepted:false", async () => {
  const r = await run(mock({ acceptReal: false }));
  assert.equal(r.accepted, false);
  assert.equal(r.acceptError, "BadAnchorSignature");
});

test("checkSettlement: a failing key() read surfaces its error, not settled(null)", async () => {
  const client = mock();
  const rc = client.readContract;
  client.readContract = async (req) => { if (req.functionName === "key") throw new Error("rpc down"); return rc(req); };
  await assert.rejects(run(client), /rpc down/);
});

// ---- T16 overwrite (#265): one record per (creator, layer, batch, root); nothing is last-write-wins ----
import { readFileSync } from "node:fs";
import { anchorFinality } from "../src/settle.mjs";
const CONTRACT_SRC = readFileSync(new URL("../contracts/BergwachtSettlement.sol", import.meta.url), "utf8");
const CONTRACT_ABI = JSON.parse(readFileSync(new URL("../contracts/out/BergwachtSettlement.json", import.meta.url), "utf8")).abi;
const fn = (name) => CONTRACT_ABI.find((e) => e.type === "function" && e.name === name);
const attestBody = () => CONTRACT_SRC.slice(CONTRACT_SRC.indexOf("function attest("), CONTRACT_SRC.indexOf("// ---", CONTRACT_SRC.indexOf("function attest(")));

// Source and compiled-ABI guards (no EVM offline; the ABI is recompiled with `node scripts/compile.mjs`).
test("T16 #265: the same batch index anchored with two roots lands in two records (the slot key includes the root)", () => {
  assert.deepEqual(fn("key").inputs.map((i) => i.name), ["creator", "layerId", "batchIndex", "stateRoot"]);
  assert.match(attestBody(), /settled\[key\(creator, layerId, batchIndex, stateRoot\)\] = Settled\(/);
  assert.doesNotMatch(attestBody(), /settled\[key\(creator, layerId, batchIndex\)\]/);
});

test("T16 #265: proveBalance names the root it trusts, so a later conflicting anchor cannot change what it checks", () => {
  assert.ok(fn("proveBalance").inputs.some((i) => i.name === "stateRoot" && i.type === "bytes32"));
  assert.match(CONTRACT_SRC, /settled\[key\(creator, layerId, batchIndex, stateRoot\)\]/);
});

test("T16 #265: the contract grants no finality: an attested record is evidence of a signature only", () => {
  assert.doesNotMatch(attestBody(), /isFinal|finalized|finality\s*=/);
});

test("T16 #265: check-settlement reads the record of the root it checks", async () => {
  const reads = [];
  const client = mock();
  const rc = client.readContract;
  client.readContract = async (req) => { reads.push(req); return rc(req); };
  await run(client);
  assert.deepEqual(reads.find((r) => r.functionName === "key").args, [CREATOR, RECEIPT.layerId, BigInt(RECEIPT.layerHeight), `0x${ROOT}`]);
});

// ---- anchorFinality (#265): final only against the canonical finalized Diana batch ----
const batchRest = (impl) => ({ getBatch: impl });
const REC = { rollupId: "r1", batchIndex: 4, stateRoot: "ab".repeat(32) };
const chainBatch = (over = {}) => ({ rollupId: "r1", batchIndex: 4, stateRoot: "0x" + "ab".repeat(32), status: "BATCH_STATUS_FINALIZED", ...over });

test("anchorFinality: root equals the canonical finalized batch -> final", async () => {
  const r = await anchorFinality(REC, batchRest(async () => chainBatch()));
  assert.equal(r.state, "final");
});

test("anchorFinality: a validly signed anchor for another root at that index is root-mismatch, never final", async () => {
  const r = await anchorFinality({ ...REC, stateRoot: "cd".repeat(32) }, batchRest(async () => chainBatch()));
  assert.equal(r.state, "root-mismatch");
  assert.equal(r.chainRoot, "ab".repeat(32));
});

test("anchorFinality: a matching root whose batch is still in its window or rejected is not-final", async () => {
  assert.equal((await anchorFinality(REC, batchRest(async () => chainBatch({ status: "BATCH_STATUS_SUBMITTED" })))).state, "not-final");
  assert.equal((await anchorFinality(REC, batchRest(async () => chainBatch({ status: "BATCH_STATUS_REJECTED" })))).state, "not-final");
});

test("anchorFinality: a failed read is unavailable, distinct from root-mismatch and from final", async () => {
  const down = await anchorFinality(REC, batchRest(async () => { throw new Error("rpc down"); }));
  assert.equal(down.state, "unavailable");
  assert.match(down.error, /rpc down/);
  const gone = await anchorFinality(REC, batchRest(async () => { throw Object.assign(new Error("404"), { status: 404 }); }));
  assert.equal(gone.state, "unavailable");
  assert.equal(gone.notFound, true);
  const none = await anchorFinality(REC, batchRest(async () => null));
  assert.equal(none.state, "unavailable");
});

test("anchorFinality: a record for another batch index or without a root is not final", async () => {
  assert.equal((await anchorFinality(REC, batchRest(async () => chainBatch({ batchIndex: 5 })))).state, "unavailable");
  assert.equal((await anchorFinality(REC, batchRest(async () => chainBatch({ stateRoot: undefined })))).state, "unavailable");
});
