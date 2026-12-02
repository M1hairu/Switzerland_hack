# Network replay coverage (testnet, read-only)

Observed 2026-12-02T23:26:48.923Z (chain height 11173317 when this snapshot was merged; each rollup carries its own `replayedAtHeight` in [net-coverage.json](net-coverage.json)).

| | |
|---|---|
| active rollups listed | 26 |
| rollups with at least one reproduced batch | 16 |
| batches (non-rejected) | 4878 |
| **reproduced** (inbox range hash and state root both match our replay) | 616 |
| **divergent** | 0 |
| **unchecked** | 4262 |
| reconciles (reproduced + divergent + unchecked = total) | true |

Unchecked, by reason:

| batches | reason |
|---|---|
| 3960 | run budget exhausted: inbox history scan unfinished |
| 282 | history pruned by the node: cannot re-execute from genesis |
| 20 | not qledger-v1 (unknown) |

Command (keyless, read-only): `node bin/bergwacht.mjs board --coverage --only <idHash> --parallel-posts 1 --cache <dir> --minutes M --merge-prev evidence/net-coverage.json`. Other teams' rollups are `net-NN`; `idHash` = sha256(rollup id).

## Resume run (#291)

Keyless Diana run 2026-12-02T23:20:40Z–23:26:48Z (~6 min wall, interrupt + resume). The inbox tx-search itself is page-cached under `--cache <dir>/pages` and is interruptible by `--minutes`. Live proof: after killing the process at 8 cached pages, the next run continued at page 10/265 without re-reading finished pages; the budget stop left 13/265 `rdk_data_posted` pages on disk.

Largest remaining unchecked range: net-16 batches 0–3959 (3960 batches). Why: the public node still takes ~20–25 s per 100-tx page (~265 pages before replay can start), so the history scan did not finish inside the budget; 0 batches counted reproduced. Rerun the same command to continue from the page cache, then the validated per-batch replay checkpoint covers the rest.

Reproduce one sampled batch: `node bin/bergwacht.mjs board --only bergwacht-1 --batch 12`.
