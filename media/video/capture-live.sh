#!/usr/bin/env bash
# Read-only commands against the testnet for the demo video (#154). No key, no transaction:
# BERGWACHT_DIR is an empty temp dir, so the CLI holds no account at all.
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT=media/video/live
mkdir -p "$OUT"
export BERGWACHT_DIR=$(mktemp -d) BERGWACHT_ROLLUP=bergwacht-1 FORCE_COLOR=1
run() { local name=$1; shift; node bin/bergwacht.mjs "$@" > "$OUT/$name.txt" 2>&1; echo "$OUT/$name.txt"; }
run status status
run verify-receipt verify evidence/receipt-bergwacht-1-batch0.json
run check-ticket check-ticket evidence/ticket-bergwacht-1-23.json
run check-settlement check-settlement bergwacht-1 0
rm -rf "$BERGWACHT_DIR"
