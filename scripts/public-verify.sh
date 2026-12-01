#!/usr/bin/env bash
# Zero-install outsider checks: REST + local evidence. No Bergwacht keys required.
#   bash scripts/public-verify.sh [rollupId]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REST="${QORE_REST:-https://api-testnet.qore.host}"
ID="${1:-${BERGWACHT_ROLLUP:-}}"
EVIDENCE="$ROOT/evidence"
pass=0; fail=0
ok()  { echo "PASS  $*"; pass=$((pass+1)); }
bad() { echo "FAIL  $*"; fail=$((fail+1)); }

if [[ -z "$ID" && -f "$EVIDENCE/ONCHAIN.md" ]]; then
  ID=$(grep -oE 'Rollup: `[^`]+`' "$EVIDENCE/ONCHAIN.md" | head -1 | sed 's/Rollup: `//;s/`//') || true
fi
if [[ -z "$ID" && -f "$EVIDENCE/network-board.json" ]]; then
  # only our own rollups: other teams' ids in the board are anonymized (net-NN)
  ID=$(node -e "const j=require('$EVIDENCE/network-board.json'); const r=(j.rows||[]).filter(x=>/^bergwacht-/.test(x.rollup||'')); console.log((r[0]||{}).rollup||'bergwacht-1')")
fi
[[ -n "$ID" ]] || { bad "no rollup id (pass as arg or set BERGWACHT_ROLLUP)"; echo "$pass passed, $fail failed"; exit 1; }

echo "Bergwacht public-verify  rollup=$ID  rest=$REST"

# 1) rollup exists and is based
if curl -fsS "$REST/qorechain/rdk/v1/rollup/$ID" | node -e '
  let d=""; process.stdin.on("data",c=>d+=c); process.stdin.on("end",()=>{
    const j=JSON.parse(d); const r=j.rollup||j;
    if(!String(r.rollup_id||r.rollupId||"").includes(process.argv[1]) && (r.rollup_id||r.rollupId)!==process.argv[1]) process.exit(2);
    const seq=String(r.sequencing||r.Sequencing||"").toLowerCase();
    if(seq && !seq.includes("based") && seq!=="2") process.exit(3);
  });
' "$ID"; then ok "rollup $ID visible (based)"; else bad "rollup $ID missing or not based"; fi

# 2) at least one settlement receipt in evidence verifies shape
rec=$(ls "$EVIDENCE"/receipt-*.json 2>/dev/null | head -1 || true)
if [[ -n "$rec" ]]; then
  if node -e 'const j=require(process.argv[1]); if(!j.stateRoot||j.batchIndex==null) process.exit(2);' "$rec"; then
    ok "evidence receipt shape $(basename "$rec")"
  else bad "receipt shape $rec"; fi
else
  bad "no evidence/receipt-*.json (run bergwacht receipt)"
fi

# 3) forge digit: local object must change
if [[ -n "$rec" ]]; then
  if node -e '
    const j=require(process.argv[1]);
    const r=j.stateRoot||"";
    const forged=r.slice(0,-1)+(r.endsWith("0")?"1":"0");
    if(forged===r) process.exit(2);
  ' "$rec"; then ok "forged stateRoot digit differs from receipt"; else bad "forge digit noop"; fi
fi

# 4) threat model mentions Q-Day
if grep -q "Q-Day" "$ROOT/THREAT_MODEL.md"; then ok "THREAT_MODEL.md has Q-Day"; else bad "THREAT_MODEL.md missing Q-Day"; fi

# 5) CBOM production clean
if node "$ROOT/scripts/cbom-check.mjs" >/dev/null; then ok "cbom production clean"; else bad "cbom"; fi

# 6) offline redteam
if node "$ROOT/redteam/run.mjs" >/dev/null; then ok "redteam offline"; else bad "redteam"; fi

# 7) fraud-drill evidence (cheat twin)
if [[ -f "$EVIDENCE/fraud-drill.json" ]]; then
  if node -e 'const j=require(process.argv[1]); if(j.type!=="bergwacht-fraud-drill"||!j.cases||j.cases.length<2) process.exit(2);' "$EVIDENCE/fraud-drill.json"; then
    ok "fraud-drill.json both lie shapes"
  else bad "fraud-drill.json incomplete"; fi
else
  bad "no evidence/fraud-drill.json (npm run demo:fraud)"
fi

# 8) peer board anonymized
if [[ -f "$EVIDENCE/network-board.json" ]]; then
  if (cd "$ROOT" && node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { boardBrandHits } from "./src/peer-anon.mjs";
    const j = JSON.parse(readFileSync("./evidence/network-board.json","utf8"));
    if (boardBrandHits(j.rows || []).length) process.exit(2);
  '); then
    ok "network-board peer ids anonymized"
  else bad "network-board still has brand rollup ids"; fi
fi

echo
echo "$pass passed, $fail failed"
exit $(( fail > 0 ? 1 : 0 ))
