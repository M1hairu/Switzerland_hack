#!/usr/bin/env bash
# Mutation pass for the security code (#189): break pairInstructions, the payer-signature check,
# the challenge gates and the watchtower one way at a time, and run only the tests that cover
# that file. A surviving mutation is a missing test.
#   bash scripts/mutations-security.sh   → one line per mutation, exit 1 on any LIVED or SKIP
# Files are restored after every mutation, also on Ctrl-C.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"

SEALED=src/sealed.mjs CHAL=src/challenge.mjs WT=src/watchtower.mjs
SEALED_T="test/sealed.test.mjs test/binding.test.mjs test/payer-sig.test.mjs test/recipient-bind.test.mjs"
CHAL_T="test/challenge.test.mjs test/challenge-retry.test.mjs"
WT_T="test/replay.test.mjs test/replayer-serial.test.mjs test/challenge.test.mjs test/fraud-drill.test.mjs"

backup="$(mktemp -d)"
for f in $SEALED $CHAL $WT; do cp "$f" "$backup/$(basename "$f")"; done
restore() { for f in $SEALED $CHAL $WT; do cp "$backup/$(basename "$f")" "$f"; done; }
trap 'restore; rm -rf "$backup"' EXIT

survived=0
total=0
# mut <file> <tests> <description> <exact text> <replacement>   (first occurrence, literal)
mut() {
  local file="$1" tests="$2" desc="$3" from="$4" to="$5"
  total=$((total + 1))
  restore
  before="$(md5sum "$file")"
  FROM="$from" TO="$to" FILE="$file" node -e '
    const fs = require("fs"); const s = fs.readFileSync(process.env.FILE, "utf8");
    const i = s.indexOf(process.env.FROM);
    if (i >= 0) fs.writeFileSync(process.env.FILE, s.slice(0, i) + process.env.TO + s.slice(i + process.env.FROM.length));'
  if [ "$(md5sum "$file")" = "$before" ]; then
    echo "SKIP   $desc (pattern not found, update the mutation)"; survived=1; return
  fi
  # shellcheck disable=SC2086
  if node --test $tests >/dev/null 2>&1; then
    echo "LIVED  $desc"; survived=1
  else
    echo "KILLED $desc"
  fi
}

# pairInstructions: the 7 binding rules, each switched off in turn
mut $SEALED "$SEALED_T" "pair rule 1 off (as first branch)" 'if (!next) reason = "no entry after it";' 'if (false) reason = "no entry after it";'
mut $SEALED "$SEALED_T" "pair rule 2 off: next entry has another poster" 'else if (next.poster !== poster)' 'else if (false)'
mut $SEALED "$SEALED_T" "pair rule 3 off: next entry is not an L2 transaction" 'else if (!tx) reason' 'else if (false) reason'
mut $SEALED "$SEALED_T" "pair rule 4 off: L2 transaction hash differs" 'else if (bytesToHex(l2TxHash(next.payload)) !== bytesToHex(post.txHash))' 'else if (false)'
mut $SEALED "$SEALED_T" "pair rule 5 off: other L1 transaction" 'else if (entries[i].txHash && next.txHash && entries[i].txHash !== next.txHash)' 'else if (false)'
mut $SEALED "$SEALED_T" "pair rule 6 off: L2 transaction did not execute" 'else if (executed && !executed[i + 1])' 'else if (false)'
mut $SEALED "$SEALED_T" "pair rule 7 off: poster not linked to payer" 'else if (links && links.get(senderId(tx)) !== poster)' 'else if (false)'
mut $SEALED "$SEALED_T" "pair order: link check before hash check" 'else if (bytesToHex(l2TxHash(next.payload)) !== bytesToHex(post.txHash)) reason = "next L2 transaction has another hash";' 'else if (links && links.get(senderId(tx)) !== poster) reason = "poster is not the wallet linked to the payer'"'"'s L2 account"; else if (bytesToHex(l2TxHash(next.payload)) !== bytesToHex(post.txHash)) reason = "next L2 transaction has another hash";'

# payer signature
mut $SEALED "$SEALED_T" "payer signature always accepted" 'checks.payerSig = ml_dsa44.verify(sig, jsonBytes, tx.publicKey);' 'checks.payerSig = true;'
mut $SEALED "$SEALED_T" "payer signature checked against wrong message" 'ml_dsa44.verify(sig, jsonBytes, tx.publicKey)' 'ml_dsa44.verify(sig, new Uint8Array(jsonBytes.length), tx.publicKey)'

# challenge gates
mut $CHAL "$CHAL_T" "proof gate removed (unchecked proof sent)" 'if (!proofOk) return' 'if (false) return'
mut $CHAL "$CHAL_T" "window gate removed (challenge after the window)" 'if (!windowOpen) return' 'if (false) return'
mut $CHAL "$CHAL_T" "already-rejected gate removed" 'if (alreadyRejected) return' 'if (false) return'
mut $CHAL "$CHAL_T" "no-fraud gate removed" 'if (!verdict || verdict.valid !== false) return' 'if (!verdict) return'
mut $CHAL "$CHAL_T" "failed send throws: stops the sync" 'attempts.set(key, { failed: true, error: e.message, batch: b });' 'attempts.set(key, { failed: true, error: e.message, batch: b }); throw e;'
mut $CHAL "$CHAL_T" "retry stops the sync on an error" '} catch { /* a retry never stops the loop */ }' '} catch (e) { throw e; }'

# watchtower
mut $WT "$WT_T" "batch marked verified without comparing roots" 'if (stateOk && wOk) {' 'if (true) {'
mut $WT "$WT_T" "state root not compared" 'if (stateOk && wOk) {' 'if (wOk) {'
mut $WT "$WT_T" "withdrawals root not compared" 'if (stateOk && wOk) {' 'if (stateOk) {'
mut $WT "$WT_T" "rejected batch not skipped (replayed as standing)" 'if (isRejected(b.status)) {
        let own' 'if (false) {
        let own'

restore
exit "$survived"
