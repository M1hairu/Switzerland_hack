import { test } from "node:test";
import assert from "node:assert/strict";
import { makeCoverageBody, coverageMessage, fingerprintCoverage } from "../src/coverage.mjs";

test("coverage complete when nothing bare/unbound/stale", () => {
  const b = makeCoverageBody({
    chainId: "qorechain-diana", rollupId: "x", batchIndex: 1, batchStatus: "FINAL",
    rootsMatch: true, sealed: 2, bare: 0, unbound: 0, toAuditor: 2, stale: 0, watcher: "qor1w",
  });
  assert.equal(b.coverage, "complete");
  assert.ok(coverageMessage(b).byteLength > 20);
  assert.equal(fingerprintCoverage(b).length, 64);
});

test("T7: a bare payment is coverage missing-seal; a retired key is retired-kem", () => {
  assert.equal(makeCoverageBody({
    chainId: "c", rollupId: "r", batchIndex: 0, batchStatus: "p", rootsMatch: true,
    sealed: 1, bare: 1, unbound: 0, toAuditor: 1, stale: 0, watcher: "w",
  }).coverage, "missing-seal");
  assert.equal(makeCoverageBody({
    chainId: "c", rollupId: "r", batchIndex: 0, batchStatus: "p", rootsMatch: true,
    sealed: 1, bare: 0, unbound: 0, toAuditor: 0, stale: 1, watcher: "w",
  }).coverage, "retired-kem");
});
