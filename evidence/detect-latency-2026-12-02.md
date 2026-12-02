# Keyless detection: fixture correctness and live latency (2026-12-02, #295)

Two separate measurements. Do not read one as the other.

## 1. Fixture detection (offline, mocked REST, NOT live latency)

Reproduce: `node scripts/detect-bench.mjs` (also run by `npm test`). Each case runs through the real
`watch --observe --once` path. Result: 4 cases, **0 misses, 0 false alarms, 1 indeterminate** (unavailable
inbox data is reported indeterminate, never a match).

| case | label | observer reported |
|---|---|---|
| matching roots | honest | match |
| state-root mismatch | fraud | mismatch |
| withdrawals-root mismatch | fraud | mismatch |
| unavailable inbox data | unknown | indeterminate |

Per-case wall time was ~0.3 s, which is mostly process start-up; it is not a detection-latency figure.
Four fixtures show the classification logic, not a detection rate on real traffic.

## 2. Live, keyless, read-only, bergwacht-1 testnet

Reproduce (two observers, separate state dirs, timestamped logs):

    BERGWACHT_DIR=$(mktemp -d) BERGWACHT_ROLLUP=bergwacht-1 node bin/bergwacht.mjs watch --observe --subscribe 2>&1 \
      | while IFS= read -r l; do echo "$(date -u +%FT%T.%3NZ) $l"; done > observer.log
    node scripts/detect-live-report.mjs observer.log

Window: 22:05:36 to about 22:23 UTC, 2026-12-02 (about 17 minutes). Logs: `detect-latency-2026-12-02-observerA.log`, `-observerB.log`.

**Live n = 0.** No batch_submitted event arrived in the window on bergwacht-1, so there is no live
event-to-verification latency, block lag or per-batch matching to report. No number is invented.

**Catch-up (empty dir, existing history; NOT live latency):** each observer re-executed all 15 existing
batches (0-14) from an empty state dir, every root matched, in 6.45 s (A) and 6.34 s (B) from start to the last batch line.
An earlier first pair of runs was lost when a shared temp dir was wiped; the figures above are from the rerun.

Not met: live detection latency per batch (n=0). Needs a window that contains a new batch.
