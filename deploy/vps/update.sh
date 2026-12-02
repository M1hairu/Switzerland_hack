#!/usr/bin/env bash
# Follow origin/<branch> in the deploy clone: reset to it, `npm ci` only when package-lock.json
# changed, refresh the systemd units when they changed, restart the dashboard. Shares one lock
# with board.sh, so a deploy never swaps the code under a running board (it waits for the next tick).
# The branch comes from ~/.config/bergwacht-site/branch (one line); no file, or the branch is gone
# from origin (merged and deleted) → main.
set -euo pipefail

main() {
  local app="${BERGWACHT_APP:-$HOME/apps/bergwacht}"
  local data="$HOME/.local/share/bergwacht-site"
  local conf="$HOME/.config/bergwacht-site/branch"
  local units="$HOME/.config/systemd/user"
  local branch=main
  [[ -s "$conf" ]] && branch="$(tr -d '[:space:]' < "$conf")"
  mkdir -p "$data"
  exec 9>"$data/deploy.lock"
  flock -n 9 || { echo "board run or another deploy holds the lock: next tick"; return 0; }

  cd "$app"
  if [[ "$branch" != main ]] && ! git ls-remote --exit-code --heads origin "$branch" >/dev/null; then
    echo "branch $branch is gone from origin: following main"
    branch=main
  fi
  git fetch --quiet origin "$branch"
  local old new
  old="$(git rev-parse HEAD)"
  new="$(git rev-parse "origin/$branch")"
  if [[ "$old" != "$new" ]]; then
    # the deploy clone holds no local edits: the board snapshot lives in $data, not in evidence/
    git reset --quiet --hard "$new"
    echo "deployed $branch ${old:0:7} → ${new:0:7}"
  fi
  if [[ ! -d node_modules ]] || ! git diff --quiet "$old" "$new" -- package-lock.json; then
    npm ci --omit=dev --no-audit --no-fund --loglevel=error
  fi

  local changed=0 f
  for f in deploy/vps/*.service deploy/vps/*.timer; do
    cmp -s "$f" "$units/$(basename "$f")" || { install -m 644 "$f" "$units/"; changed=1; }
  done
  if (( changed )); then
    systemctl --user daemon-reload
    systemctl --user restart bergwacht-update.timer bergwacht-board.timer
  fi
  if [[ "$old" != "$new" ]] || (( changed )) || ! systemctl --user is-active --quiet bergwacht-dashboard.service; then
    systemctl --user restart bergwacht-dashboard.service
  fi
  # the armed watcher (#235) is enabled by hand on a host that holds its key; follow the code
  if [[ "$old" != "$new" ]] || (( changed )); then
    if systemctl --user is-enabled --quiet bergwacht-watch.service 2>/dev/null; then systemctl --user restart bergwacht-watch.service; fi
  fi
}

main "$@"
