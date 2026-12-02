# Draft for qorechain/qorechain-rdk: qledger-v1 vs the generic transition-root validator

Status: DRAFT, NOT SUBMITTED. Nothing here was posted to github.com/qorechain/*. Publishing is a human decision (#294).

## Finding

Checked with `@qorechain/rdk` 0.9.0 (what Bergwacht pins) and on upstream `main` at `8e3026f` (v0.9.1, 2026-11-19), same fixture, same result.

Fixture: finalized batches 0 and 1 of rollup `bergwacht-1` on `qorechain-diana` (batch records from the public REST, inbox
entries from the transactions that posted them). Copy: `test/fixtures/rdk-qledger/bergwacht-1-batches-0-1.json` in this repo (104 KB).

| Path | Batch 0 (10 entries, non-empty withdrawals root) | Batch 1 (4 entries) |
|---|---|---|
| `executeQledger` state root vs chain | match | match |
| `executeQledger` withdrawals root vs chain (`withdrawalsRootMatches`) | match | match (both empty) |
| `transitionRootValidator(client, id)(batch)` | `false` | `false` |
| `fraudProofForBatch(client, id, batch)` | returns a 64-byte proof | returns a 64-byte proof |

Why: `transitionRootValidator` / `fraudProofForBatch` compare the published `stateRoot` with
`batchTransitionRoot(...)`, a SHAKE-256 over (prev root, data hash, tx count, withdrawals root). A qledger-v1 operator publishes
the ledger tree root (what `executeQledger` returns), so the two never agree for an honest batch.

Why it matters: `docs/docs/guides/watchtower.md` ("Checking a batch against the chain's rule") says the pair lets "a watchtower
need no knowledge of the rollup's execution", and the `transitionRootValidator` doc comment says a batch it rejects "is one a
challenge built by `fraudProofForBatch` wins". Since chain v3.2.8 every new optimistic rollup is qledger-v1, so a watchtower
following that guide flags every honest batch and builds a challenge against it. We did NOT test what the chain does with such a
challenge (we never sent one), so we do not claim it is upheld or dismissed; the issue is the SDK's answer, not the chain's.

Possible fixes, for the maintainers to choose: (a) docs/JSDoc say the pair is for non-qledger optimistic rollups only and point
qledger-v1 users at `executeQledger` + `buildQledgerFraudProof`; (b) `transitionRootValidator` / `fraudProofForBatch` take the
rollup's `executionVm` and throw for `qledger-v1`, or (c) delegate to a qledger path.

## Draft issue text

> **transitionRootValidator rejects every honest qledger-v1 batch**
> With 0.9.0 and main (0.9.1): for finalized batches 0 and 1 of `bergwacht-1` (qorechain-diana), `executeQledger` reproduces the
> chain's state and withdrawals roots, but `transitionRootValidator` returns `false` and `fraudProofForBatch` returns a proof. The
> watchtower guide presents both as rollup-agnostic. Repro: the attached test + fixture (`pnpm vitest run test/qledger-generic-validator.test.ts`).
> Suggest: document the limit or make both functions qledger-aware. Happy to send a PR for either.

## Draft PR description

> Adds a conformance regression test with a public fixture (two finalized qledger-v1 batches). `executeQledger` passes. The
> second test states the intended behaviour (the generic validator does not call an honest finalized batch fraud) and fails today;
> mark it `it.fails` / or land it together with fix (a), (b) or (c) above. No runtime change in this patch.

## Files

- `qledger-generic-validator.test.ts`: vitest test for `packages/ts/test/`, fixture expected at `packages/ts/test/fixtures/bergwacht-1-batches-0-1.json`.
  Run on a clone of upstream main with `pnpm install --filter "./packages/ts..." --ignore-scripts` then `npx vitest run test/qledger-generic-validator.test.ts` in `packages/ts`:
  `executeQledger` test passes, validator test fails (`expected false to be true`).
- Our pin of today's behaviour: `test/rdk-qledger-conformance.test.mjs` (runs offline in `npm test`).
