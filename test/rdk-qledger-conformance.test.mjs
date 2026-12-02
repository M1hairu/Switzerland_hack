// Conformance of @qorechain/rdk 0.9.0 on a finalized Bergwacht batch (#294).
// Fixture: batches 0 and 1 of rollup bergwacht-1 on qorechain-diana, read from the public REST
// (batch records) and from the transactions that posted the inbox entries. Offline, no keys.
//
// Two ways to ask "is this published batch right?":
//   1. executeQledger(env, state, entries): re-execute the inbox, compare state + withdrawals roots.
//   2. transitionRootValidator(client, rollupId): the documented generic predicate
//      "state root equals the canonical transition root".
// Both must accept a finalized batch the chain itself accepted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  executeQledger, QledgerLedger, transitionRootValidator, withdrawalsRootMatches, bytesToHex, hexToBytes, VERSION,
} from "@qorechain/rdk";

const fx = JSON.parse(readFileSync(new URL("./fixtures/rdk-qledger/bergwacht-1-batches-0-1.json", import.meta.url), "utf8"));
const env = { chainId: fx.chainId, rollupId: fx.rollupId };
const entriesOf = (x) => x.entries.map((e) => ({ height: BigInt(e.height), poster: e.poster, payload: hexToBytes(e.payload) }));
// Offline client: only what transitionRootValidator reads. Batches carry withdrawalsBound, so no REST call happens.
const client = { network: { chainId: fx.chainId }, rest: { getAppliedPlanHeight: async () => 0 } };

test("pinned SDK version", () => assert.equal(VERSION, "0.9.0"));

test("executeQledger reproduces the chain's state and withdrawals roots for batches 0 and 1", () => {
  const ledger = new QledgerLedger();
  for (const x of fx.batches) {
    const r = executeQledger(env, ledger, entriesOf(x));
    assert.equal(bytesToHex(r.stateRoot), x.batch.stateRoot, `state root of batch ${x.batch.batchIndex}`);
    assert.ok(withdrawalsRootMatches(x.batch.withdrawalsRoot, r.withdrawalsRoot, Boolean(x.batch.withdrawalsRootReduced)), `withdrawals root of batch ${x.batch.batchIndex}`);
  }
});

test("the generic transitionRootValidator accepts the same finalized batches", async () => {
  const validate = transitionRootValidator(client, fx.rollupId);
  for (const x of fx.batches) {
    assert.equal(x.batch.status, "finalized");
    assert.equal(await validate(x.batch), true, `batch ${x.batch.batchIndex} is finalized on chain, the validator must not call it fraud`);
  }
});
