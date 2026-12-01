#!/usr/bin/env bash
# Stop hook (CLAUDE.md, "Process"): a turn does not end with red tests. Runs `npm test` in the
# checkout the agent worked in, skipped when nothing changed since the last green run.
set -uo pipefail
input="$(cat)"
# Already blocked once in this stop: let the turn end, the red result is in the transcript.
[ "$(node -e 'console.log(!!JSON.parse(process.argv[1]).stop_hook_active)' "$input" 2>/dev/null)" = true ] && exit 0
cwd="$(node -e 'console.log(JSON.parse(process.argv[1]).cwd || ".")' "$input" 2>/dev/null || echo .)"
cd "$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null)" 2>/dev/null || exit 0
[ -f package.json ] && [ -d node_modules ] && [ -d test ] || exit 0

MARKER=".claude/.last-green-test-run"
if [ -f "$MARKER" ]; then
  changed="$(find . -type f -newer "$MARKER" -not -path './.git/*' -not -path './node_modules/*' \
    -not -path './.claude/*' -not -path './media/*' -not -path './evidence/*' 2>/dev/null | head -1)"
  [ -z "$changed" ] && exit 0
fi

if out="$(npm test --silent 2>&1)"; then
  mkdir -p .claude && touch "$MARKER"
  exit 0
fi
tail="$(printf '%s' "$out" | grep -E '^(not ok|# |ℹ (pass|fail))|Error|expected|actual' | tail -n 30)"
node -e 'console.log(JSON.stringify({decision: "block", reason: "npm test is red, fix it before ending the turn:\n" + process.argv[1]}))' "$tail"
exit 0
