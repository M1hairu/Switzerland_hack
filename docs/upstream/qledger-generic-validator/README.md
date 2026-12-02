# Draft for qorechain/qorechain-rdk: qledger-v1 vs the generic transition-root validator

Status: published on 2 Dec 2026 as https://github.com/qorechain/qorechain-rdk/issues/6 (human decision, #294). The text below is the draft it was written from; no PR has been sent.

## Finding

Checked with `@qorechain/rdk` 0.9.0 (what Bergwacht pins) and on upstream `main` at `8e3026f` (v0.9.1, 2026-11-19), same fixture, same result. Both finalized batches tested; by construction the same holds for any qledger-v1 batch.

Fixture: finalized batches 0 and 1 of rollup `bergwacht-1` on `qorechain-diana` (batch records from the public REST, inbox
entries from the transactions that posted them). Copy: `test/fixtures/rdk-qledger/bergwacht-1-batches-0-1.json` in this repo (104 KB).

| Path | Batch 0 (10 entries, non-empty withdrawals root) | Batch 1 (4 entries) |
|---|---|---|
| `executeQledger` state root vs chain | match | match |
| `executeQledger` withdrawals root vs chain (`withdrawalsRootMatches`) | match | match (both empty) |
| `transitionRootValidator(client, id)(batch)` | `false` | `false` |
| `fraudProofForBatch(client, id, batch)` | returns a 64-byte proof | returns a 64-byte proof |

Reading: this is a docs gap and a missing `executionVm` check, not a wrong computation. `transitionRootValidator` /
`fraudProofForBatch` apply the transition-root rule: they compare the published `stateRoot` with `batchTransitionRoot(...)`
(SHAKE-256 over prev root, data hash, tx count, withdrawals root). Upstream `docs/docs/concepts/settlement-paradigms.md:45-58`
(8e3026f) already says that rule applies to optimistic rollups created before v3.2.8, and that for qledger-v1 a fraud proof makes
the chain re-execute the batch. A qledger-v1 operator publishes the ledger tree root (what `executeQledger` returns), so the
transition-root check cannot agree with an honest qledger-v1 batch.

Where the generic framing misleads: `docs/docs/guides/watchtower.md:71-77` (a watchtower "needs no knowledge of the rollup's
execution"), `docs/docs/reference/api.md:134-138`, `docs/docs/reference/cli-qorollup.md:282-287`, and the function's code comment
("a batch it rejects is one a challenge built by `fraudProofForBatch` wins") present the pair as generic. Since chain v3.2.8 every
new optimistic rollup is qledger-v1, so a watchtower following the guide would flag honest batches and build a challenge against
them. We did NOT test what the chain does with such a challenge (we never sent one), so we claim nothing about it.

Suggested fixes, for the maintainers to choose, lead with (a): (a) docs/JSDoc say the pair is for pre-v3.2.8 transition-root
rollups only and point qledger-v1 users at `executeQledger` + `buildQledgerFraudProof`; (b) the two functions take the rollup's
`executionVm` and throw for `qledger-v1`; (c) they delegate to a qledger path.

Repro (one command, in `packages/ts` of upstream main, fixture copied to `test/fixtures/`): `pnpm vitest run test/qledger-generic-validator.test.ts`

## Draft issue text

> **Docs: transitionRootValidator / fraudProofForBatch are for pre-v3.2.8 rollups; qledger-v1 needs an executionVm check or a note**
> `settlement-paradigms.md` limits the transition-root rule to optimistic rollups created before v3.2.8, but the watchtower guide,
> api.md, cli-qorollup.md and the function comment present `transitionRootValidator` / `fraudProofForBatch` as rollup-agnostic.
> On finalized batches 0 and 1 of `bergwacht-1` (qorechain-diana), `executeQledger` reproduces the chain's roots, while
> `transitionRootValidator` returns `false` and `fraudProofForBatch` returns a proof. Repro: attached test + fixture,
> `pnpm vitest run test/qledger-generic-validator.test.ts`. Suggest (a) a docs/JSDoc note pointing qledger-v1 users at
> `executeQledger` + `buildQledgerFraudProof`; optionally (b) an `executionVm` guard. Happy to send a PR.

## Draft PR description

> Adds a conformance regression test with a public fixture (two finalized qledger-v1 batches). `executeQledger` passes. The
> second test states the intended behaviour and fails today; land it with fix (a), (b) or (c) above, or mark it `it.fails`.
> No runtime change in this patch.

## Files

- `qledger-generic-validator.test.ts`: vitest test for `packages/ts/test/`, fixture expected at `packages/ts/test/fixtures/bergwacht-1-batches-0-1.json`.
  Setup: `pnpm install --filter "./packages/ts..." --ignore-scripts`. Today `executeQledger` passes and the validator test fails (`expected false to be true`).
- Our pin of today's behaviour: `test/rdk-qledger-conformance.test.mjs` (runs offline in `npm test`).
