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

Command (keyless, read-only, no post cap) for the net-16 row: `node bin/bergwacht.mjs board --coverage --only 8d693857c1c02a82fcfc98a75f9278e3c5632be0e0289e88072aa1c122867a1b --merge-prev evidence/net-coverage.json` (code at 85f506d, PR #327: --merge-prev is not on main yet; net-16 posts pre-fetched on the VPS into the Inbox cache, run log: evidence/net16-pruned-run-2026-12-02.md). The other rollups' rows are kept from the earlier full run, each with its own `replayedAtHeight`.

Run note: net-16 (3,965 batches) is unchecked, reason "history pruned by the node": all 42,649 of its inbox entries were downloaded and the replay ran to completion on 2 Dec 2026 at 23:56 UTC (run log: evidence/net16-pruned-run-2026-12-02.md), but the node no longer serves the inbox accumulator at its early sequences ("the chain no longer holds the accumulator"), so no range can be authenticated from genesis and no batch is counted as reproduced. Fix path, not done yet: authenticate the whole inbox at once by accumulating every entry from sequence 1 and comparing with the latest accumulator the node still serves.

Reproduce one sampled batch: `node bin/bergwacht.mjs board --only bergwacht-1 --batch 12` (prints the committed dataHash next to the recomputed range hash, and the published state root next to the replayed one).
