# Network replay coverage (testnet, read-only)

Observed 2026-12-02T21:49:59.530Z (chain height 11169487 when the run was assembled; each rollup carries its own `replayedAtHeight` in [net-coverage.json](net-coverage.json)).

| | |
|---|---|
| active rollups listed | 26 |
| rollups with at least one reproduced batch | 16 |
| batches (non-rejected) | 4861 |
| **reproduced** (inbox range hash and state root both match our replay) | 616 |
| **divergent** | 0 |
| **unchecked** | 4245 |
| reconciles (reproduced + divergent + unchecked = total) | true |

Unchecked, by reason:

| batches | reason |
|---|---|
| 3943 | run budget exhausted: the replay of this rollup did not complete |
| 282 | history pruned by the node: cannot re-execute from genesis |
| 20 | not qledger-v1 (unknown) |

Command (keyless, read-only, no post cap): `node bin/bergwacht.mjs board --coverage --jobs 8 --cache <dir>, then the same command with --minutes -1 (budget already spent: rollups without a finished replay are listed unchecked with reason "run budget exhausted")`. Other teams' rollups are `net-NN`; `idHash` = sha256(rollup id), so `board --only <id|idHash> --batch N` reproduces any row.

Run note: net-16 (3,943 batches) did not finish: two full replay attempts (~16 and ~39 min) ended without a result before the deadline, so all its batches are unchecked and none counted as reproduced. The other rollups were replayed in full by the same command; a re-run with a working net-16 replay fills it in.

Reproduce one sampled batch: `node bin/bergwacht.mjs board --only bergwacht-1 --batch 12` (prints the committed dataHash next to the recomputed range hash, and the published state root next to the replayed one).
