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

## Resume attempt (#291)

Observed 2026-12-02T22:15:45Z to about 22:27Z (keyless, read-only): `board --coverage --only <net-16 id> --cache <dir> --concurrency 8 --minutes 9`. Result for net-16: 0 reproduced, 0 divergent, 3,943 unchecked; the totals above are unchanged.

Largest remaining unchecked range: net-16 batches 0-3942. Why: the replay cannot start until the node's tx search has paged through the rollup's posts; one 100-tx page measured 15.2 s, and that scan is neither resumable nor interruptible by the run budget yet. Checkpoint/resume covers the replay phase (tested offline on a 5,000-batch fixture); making the history scan itself resumable and parallel is the next step.
