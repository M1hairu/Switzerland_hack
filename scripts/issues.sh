#!/usr/bin/env bash
# Tasks are GitHub issues (CLAUDE.md, "Process"). One issue = one worktree = one branch = one PR.
#
#   bash scripts/issues.sh take <N> [topic]   assign me, comment "▶ taken", open .claude/worktrees/<N>-<topic>
#   bash scripts/issues.sh board              open issues: who has what, what is free, blockers first
#   bash scripts/issues.sh note <N> "<done>" "<next>" ["<blocker>"]   progress comment (agent memory)
#   bash scripts/issues.sh create "<title>" <body-file> [label...]
#   bash scripts/issues.sh check [path]       exit 0 only if path may be edited: see cmd_check
set -uo pipefail

die() { echo "[issues] $*" >&2; exit 1; }

repo_root() { git rev-parse --show-toplevel 2>/dev/null || die "not inside the repository"; }

# A path may be edited when it is outside a repository that uses this process (scratchpad, memory,
# other repos), or when its repository is on branch worktree-<N>-<topic> and issue #N is open and
# assigned to the current gh user.
cmd_check() {
  local path="${1:-.}" dir top branch n me json verdict
  dir="$path"
  while [ ! -d "$dir" ]; do
    local parent; parent="$(dirname "$dir")"
    [ "$parent" = "$dir" ] && return 0
    dir="$parent"
  done
  top="$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null)" || return 0
  [ -f "$top/scripts/issues.sh" ] || return 0

  branch="$(git -C "$top" branch --show-current)"
  if [[ ! "$branch" =~ ^worktree-([0-9]+)- ]]; then
    die "branch '${branch:-detached}' is not worktree-<N>-<topic>. Take an issue first: bash scripts/issues.sh take <N> <topic> (no issue yet: bash scripts/issues.sh create)"
  fi
  n="${BASH_REMATCH[1]}"
  me="$(gh api user -q .login 2>/dev/null)" || die "gh is not available or not logged in: cannot confirm issue #$n is taken"
  json="$(cd "$top" && gh issue view "$n" --json state,assignees 2>/dev/null)" || die "cannot read issue #$n"
  verdict="$(node -e '
    const j = JSON.parse(process.argv[1]); const me = process.argv[2];
    if (j.state !== "OPEN") console.log("issue is " + j.state);
    else if (!j.assignees.some(a => a.login === me)) console.log("not assigned to " + me + " (" + (j.assignees.map(a => a.login).join(", ") || "nobody") + ")");
  ' "$json" "$me" 2>/dev/null)" || die "#$n: cannot read the answer from gh, refusing"
  [ -z "$verdict" ] || die "#$n: $verdict. Run: bash scripts/issues.sh take $n"
  return 0
}

cmd_take() {
  local n="${1:?issue number}" topic="${2:-}" root wt branch
  root="$(git rev-parse --path-format=absolute --git-common-dir)/.."
  root="$(cd "$root" && pwd)"
  if [ -z "$topic" ]; then
    topic="$(gh issue view "$n" --json title -q .title | tr '[:upper:]' '[:lower:]' | tr -cs 'a-z0-9' '-' | cut -c1-24 | sed 's/-*$//')"
  fi
  branch="worktree-$n-$topic"
  wt="$root/.claude/worktrees/$n-$topic"
  gh issue edit "$n" --add-assignee @me >/dev/null || die "cannot assign #$n"
  git -C "$root" fetch -q origin main
  if [ ! -d "$wt" ]; then
    if git -C "$root" show-ref -q --verify "refs/remotes/origin/$branch"; then
      git -C "$root" worktree add -q "$wt" -b "$branch" "origin/$branch"   # continue someone's branch
    else
      git -C "$root" worktree add -q "$wt" -b "$branch" origin/main
    fi
    if [ -d "$root/node_modules" ]; then
      ln -s "$root/node_modules" "$wt/node_modules"
      echo "[issues] node_modules is shared with the main checkout (symlink): never npm ci/install in this worktree; run it in $root (#184)" >&2
    fi
  fi
  gh issue comment "$n" -b "▶ taken, branch \`$branch\`" >/dev/null
  echo "$wt"
}

cmd_board() {
  echo "== blockers"
  gh issue list --state open --label blocker --json number,title,assignees \
    -q '.[] | "#\(.number) \(.title) [\(.assignees | map(.login) | join(",") | if . == "" then "free" else . end)]"'
  echo "== open"
  gh issue list --state open --limit 100 --json number,title,assignees,updatedAt \
    -q 'sort_by(.number) | .[] | "#\(.number) \(.title) [\(.assignees | map(.login) | join(",") | if . == "" then "free" else . end)] \(.updatedAt[0:16])"'
  echo "== open PRs"
  gh pr list --state open --json number,title,headRefName -q '.[] | "PR #\(.number) \(.headRefName): \(.title)"'
}

cmd_note() {
  local n="${1:?issue number}" done="${2:?done}" next="${3:-}" blocker="${4:-none}"
  gh issue comment "$n" -b "$(printf '**Done:** %s\n**Next:** %s\n**Blocker:** %s\n' "$done" "$next" "$blocker")" >/dev/null
  echo "noted on #$n"
}

cmd_create() {
  local title="${1:?title}" body="${2:?body file}"; shift 2
  local labels=(); for l in "$@"; do labels+=(--label "$l"); done
  gh issue create --title "$title" --body-file "$body" "${labels[@]}"
}

case "${1:-help}" in
  check)  shift; cmd_check "$@" ;;
  take)   shift; cmd_take "$@" ;;
  board)  shift; cmd_board "$@" ;;
  note)   shift; cmd_note "$@" ;;
  create) shift; cmd_create "$@" ;;
  *) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//' ;;
esac
