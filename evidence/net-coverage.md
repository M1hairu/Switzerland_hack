# Network replay coverage (testnet, read-only)

Observed 2026-12-02T23:56:26.290Z (chain height 11174680 when the run was assembled; each rollup carries its own `replayedAtHeight` in [net-coverage.json](net-coverage.json)).

| | |
|---|---|
| active rollups listed | 26 |
| rollups with at least one reproduced batch | 16 |
| batches (non-rejected) | 4883 |
| **reproduced** (inbox range hash and state root both match our replay) | 616 |
| **divergent** | 0 |
| **unchecked** | 4267 |
| reconciles (reproduced + divergent + unchecked = total) | true |

Unchecked, by reason:

| batches | reason |
|---|---|
| 4247 | history pruned by the node: cannot re-execute from genesis |
| 20 | not qledger-v1 (unknown) |

Command (keyless, read-only, no post cap): `node bin/bergwacht.mjs board --coverage --only 8d693857c1c02a82fcfc98a75f9278e3c5632be0e0289e88072aa1c122867a1b --merge-prev evidence/net-coverage.json` (BERGWACHT_DIR holding inbox-<rollup>.json assembled from the posts pages fetched on the VPS; without it the same command downloads them itself, ~75 min). The other rollups' rows are kept from the earlier full run, each with its own `replayedAtHeight`.

Run note: net-16 (3,965 batches) is unchecked, reason "history pruned by the node": all 42,649 of its inbox entries were downloaded (pages fetched read-only from our VPS, contiguous, deposits included) and the replay ran to completion on 2 Dec 2026 at 23:55 UTC, but the node no longer serves the inbox accumulator at its early sequences ("the chain no longer holds the accumulator"), so no range can be authenticated from genesis and no batch is counted as reproduced. Fix path, not done yet: authenticate the whole inbox at once by accumulating every entry from sequence 1 and comparing with the latest accumulator the node still serves.

Reproduce one sampled batch: `node bin/bergwacht.mjs board --only bergwacht-1 --batch 12` (prints the committed dataHash next to the recomputed range hash, and the published state root next to the replayed one).
