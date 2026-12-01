#!/usr/bin/env bash
# One network-board run: `bergwacht board` (read-only, ~9 min), then publish its snapshot to
# ~/.local/share/bergwacht-site/network-board.json, which the dashboard reads ($BERGWACHT_BOARD_FILE).
# Serial: the lock is shared with update.sh, so two runs never overlap and the code never changes mid-run.
set -euo pipefail

main() {
  local app="${BERGWACHT_APP:-$HOME/apps/bergwacht}"
  local data="$HOME/.local/share/bergwacht-site"
  mkdir -p "$data" "${BERGWACHT_DIR:-$data/board}"
  exec 9>"$data/deploy.lock"
  flock -w 300 9 || { echo "lock busy for 5 min: skipping this run"; return 0; }

  cd "$app"
  local status=0
  timeout 25m node bin/bergwacht.mjs board || status=$?
  if [[ $status -eq 0 ]] && node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' evidence/network-board.json; then
    cp evidence/network-board.json "$data/network-board.json.tmp"
    mv "$data/network-board.json.tmp" "$data/network-board.json"
  fi
  # keep the clone clean for update.sh: the committed snapshot stays as it is in git
  git checkout --quiet -- evidence/network-board.json 2>/dev/null || true
  return "$status"
}

main "$@"
