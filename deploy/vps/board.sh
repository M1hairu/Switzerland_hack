#!/usr/bin/env bash
# One network-board run: `bergwacht board` (read-only, ~9 min), then publish its snapshot to
# ~/.local/share/bergwacht-site/network-board.json, which the dashboard reads ($BERGWACHT_BOARD_FILE).
# Serial: the lock is shared with update.sh, so two runs never overlap and the code never changes mid-run.
# Time budget: lock wait 2 min + board 22 min < the unit's TimeoutStartSec (28 min), and the trap
# restores the committed evidence/network-board.json on every exit, so the clone stays clean.
set -euo pipefail

main() {
  local app="${BERGWACHT_APP:-$HOME/apps/bergwacht}"
  local data="$HOME/.local/share/bergwacht-site"
  mkdir -p "$data" "${BERGWACHT_DIR:-$data/board}"
  exec 9>"$data/deploy.lock"
  flock -w 120 9 || { echo "lock busy for 2 min: skipping this run"; return 0; }

  cd "$app"
  # the path is bound now: the trap fires after main() returned, when the local $app is gone (#228)
  trap "git -C $(printf %q "$app") checkout --quiet -- evidence/network-board.json 2>/dev/null || true" EXIT
  local status=0
  timeout 22m node bin/bergwacht.mjs board || status=$?
  if [[ $status -eq 0 ]] && node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' evidence/network-board.json; then
    cp evidence/network-board.json "$data/network-board.json.tmp"
    mv "$data/network-board.json.tmp" "$data/network-board.json"
  fi
  return "$status"
}

main "$@"
