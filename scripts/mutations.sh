#!/usr/bin/env bash
# Mutation pass for the process guard (#13): break the implementation one way at a time and
# check that test/process.test.mjs turns red. A surviving mutation is a missing test.
#   bash scripts/mutations.sh        → one line per mutation, exit 1 if any survived
# Files are restored after every mutation, also on Ctrl-C.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"

ISSUES=scripts/issues.sh
HOOK=.claude/hooks/check-issue.sh
backup="$(mktemp -d)"
cp "$ISSUES" "$backup/issues.sh"; cp "$HOOK" "$backup/hook.sh"
restore() { cp "$backup/issues.sh" "$ISSUES"; cp "$backup/hook.sh" "$HOOK"; }
trap 'restore; rm -rf "$backup"' EXIT

# file | description | sed expression
MUTATIONS=(
  "$ISSUES|closed issue accepted|s/j.state !== \"OPEN\"/false/"
  "$ISSUES|someone else's issue accepted|s/!j.assignees.some/false \&\& !j.assignees.some/"
  "$ISSUES|any branch accepted|s/\^worktree-(\[0-9\]+)-/^(.*)/"
  "$ISSUES|unreadable gh answer accepted|s/2>\/dev\/null)\" || die \"#\$n: cannot read the answer/2>\/dev\/null)\" || true \"/"
  "$HOOK|cd before git ignored|s/dir = path.resolve(dir, unq(words\[1\])); continue;/continue;/"
  "$HOOK|subshell ( cd … ) ignored|s/replace(\/\^\[({\]\\\\s\*\/, \"\")/replace(\/^\$\/, \"\")/"
  "$HOOK|~ in cd not expanded|s/process.env.HOME || \"~\"/\"~\"/"
  "$HOOK|git commit not checked|s/words\[w\] === \"commit\" || //"
  "$HOOK|malformed input accepted|s/exit 2; }/exit 0; }/"
  "$HOOK|npm ci on a shared node_modules allowed|s/if \[ -L \"\$dir\/node_modules\" \]; then/if false; then/"
  "$HOOK|npm ci not recognised|s/const WRITES = \[\"ci\", /const WRITES = [\"zz\", /"
  "$HOOK|npm subcommand keeps a closing paren|s/.replace(\/\[)}\]+\$\/, \"\")//"
)

survived=0
for m in "${MUTATIONS[@]}"; do
  IFS='|' read -r file desc expr <<< "$m"
  restore
  before="$(md5sum "$file")"
  sed -i "$expr" "$file"
  if [ "$(md5sum "$file")" = "$before" ]; then
    echo "SKIP   $desc (pattern not found, update the mutation)"; survived=1; continue
  fi
  if node --test test/process.test.mjs >/dev/null 2>&1; then
    echo "LIVED  $desc"; survived=1
  else
    echo "KILLED $desc"
  fi
done
restore
exit "$survived"
