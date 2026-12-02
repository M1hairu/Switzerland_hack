# net-16 coverage run, 2 Dec 2026 23:51–23:56 UTC (read-only, keyless)

Log of the run behind the net-16 row in [net-coverage.json](net-coverage.json) (#329).

1. **Posts.** `rdk_data_posted` pages 1–265 (100 txs each) of net-16 (`idHash` 8d693857…7a1b) were
   fetched read-only through `/cosmos/tx/v1beta1/txs` from our VPS, which answers at ~2.5 s per page,
   against ~10 s from the laptop. Deposits (`rdk_rollup_deposit`): 5.
2. **Index.** They were assembled into the `Inbox` cache file `inbox-<rollup>.json` (format of `src/inbox.mjs`)
   in a fresh `BERGWACHT_DIR`: 265/265 pages, 42,649 entries, sequences 1..42,649 contiguous,
   maxHeight 11174085. `Inbox.refresh` then fetched only the posts after that height.
3. **Replay.** Code at commit 85f506d (branch `worktree-291-net16-scan`, PR #327; `--merge-prev` is
   not on `main` yet):
   `BERGWACHT_DIR=<dir> node bin/bergwacht.mjs board --coverage --only 8d693857c1c02a82fcfc98a75f9278e3c5632be0e0289e88072aa1c122867a1b --merge-prev evidence/net-coverage.json`
   → `net-16  3965 batches  0 reproduced, 0 divergent, 3965 unchecked`
   → `total 4883: 616 reproduced, 0 divergent, 4267 unchecked; 16/26 rollups with a reproduced batch`.
4. **Why unchecked.** The replayer stops in `checkedRange` (`src/inbox-read.mjs`) with
   `the chain no longer holds the accumulator at <seq>`. The node no longer serves the inbox
   accumulator for net-16's early sequences (`getPostedData`), so no range can be authenticated from
   genesis. `unreadableReason` maps this to "history pruned by the node".

Not committed: the 207 MB index and the page files. They contain other teams' payloads and can be
rebuilt with steps 1–2.
