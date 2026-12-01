#!/usr/bin/env bash
# PreToolUse (CLAUDE.md, "Process"): no edit, commit or push without a taken issue.
# Edit/Write/MultiEdit/NotebookEdit: the target file. Bash: every `git commit` / `git push` in
# command position, in the directory it runs in (`cd X && …`, `git -C X …`). Read-only commands pass.
# The decision is `scripts/issues.sh check`; a refusal exits 2 and the reason goes to the agent.
set -uo pipefail

input="$(cat)"
HOOKS="$(cd "$(dirname "$0")" && pwd)"

# Paths to check, one per line, from the tool call. Unparseable input fails closed.
out="$(node -e '
  const i = JSON.parse(process.argv[1]);
  const cwd = i.cwd || ".";
  const t = i.tool_input || {};
  const path = require("node:path");
  if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(i.tool_name)) {
    const f = t.file_path || t.notebook_path;
    if (f) console.log(path.resolve(cwd, f));
  } else if (i.tool_name === "Bash") {
    // Split on shell separators outside quotes; track cd; report git commit/push in command position.
    const cmd = t.command || "";
    const segs = []; let cur = "", q = null;
    for (let k = 0; k < cmd.length; k++) {
      const c = cmd[k];
      if (q) { if (c === q) q = null; cur += c; continue; }
      if (c === "\"" || c === "\x27") { q = c; cur += c; continue; }
      if (c === ";" || c === "\n" || c === "|" || c === "&") { segs.push(cur); cur = ""; continue; }
      cur += c;
    }
    segs.push(cur);
    let dir = cwd;
    const unq = s => s.replace(/^["\x27]|["\x27]$/g, "").replace(/^~(?=\/|$)/, process.env.HOME || "~");
    for (const raw of segs) {
      // A subshell or group opens the segment: ( cd X && git commit ), { git push; }
      const words = raw.trim().replace(/^[({]\s*/, "").split(/\s+/).filter(Boolean);
      while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift();
      if (words[0] === "cd" && words[1]) { dir = path.resolve(dir, unq(words[1])); continue; }
      // #184: npm commands that rewrite node_modules, checked against a shared (symlinked) node_modules below.
      if (words[0] === "npm") {
        // Skip global flags (with --prefix/-C changing the directory), strip a closing ) or } from the subcommand.
        let k = 1, at = dir;
        while (words[k] && words[k].startsWith("-")) {
          if ((words[k] === "--prefix" || words[k] === "-C") && words[k + 1]) { at = path.resolve(at, unq(words[k + 1])); k += 2; }
          else if (words[k].startsWith("--prefix=")) { at = path.resolve(at, unq(words[k].slice(9))); k += 1; }
          else k += 1;
        }
        const sub = (words[k] || "").replace(/[)}]+$/, "");
        const WRITES = ["ci", "clean-install", "ic", "install-clean", "isntall-clean", "it", "cit", "install-test", "install-ci-test",
          "install", "i", "in", "ins", "inst", "insta", "instal", "isnt", "isnta", "isntal", "isntall", "add",
          "uninstall", "un", "link", "ln", "unlink", "remove", "rm", "r", "update", "up", "upgrade", "udpate", "dedupe", "ddp", "prune", "rebuild", "rb"];
        if (WRITES.includes(sub)) console.log("NPM\t" + at);
        continue;
      }
      if (words[0] !== "git") continue;
      let w = 1, at = dir;
      while (words[w] && words[w].startsWith("-")) {
        if (words[w] === "-C") { at = path.resolve(at, unq(words[w + 1] || ".")); w += 2; }
        else if (words[w] === "-c") w += 2;
        else w += 1;
      }
      if (words[w] === "commit" || words[w] === "push") console.log(at);
    }
  }
' "$input")" || { echo "check-issue: cannot read the tool call, refusing (node missing or malformed input)" >&2; exit 2; }
mapfile -t targets <<< "$out"

for target in "${targets[@]}"; do
  [ -n "$target" ] || continue
  if [[ "$target" == NPM$'\t'* ]]; then
    dir="${target#NPM$'\t'}"
    # npm uses the nearest node_modules above the directory: walk up to the first one.
    while [ "$dir" != / ] && [ ! -e "$dir/node_modules" ] && [ ! -L "$dir/node_modules" ]; do dir="$(dirname "$dir")"; done
    if [ -L "$dir/node_modules" ]; then
      echo "node_modules here is a symlink to the shared node_modules of the main checkout (#184): npm ci/install would rewrite it for every worktree. Run it once in the main checkout instead." >&2
      exit 2
    fi
    continue
  fi
  dir="$target"
  while [ ! -d "$dir" ] && [ "$dir" != / ]; do dir="$(dirname "$dir")"; done
  top="$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null)" || continue
  script="$top/scripts/issues.sh"
  [ -f "$script" ] || continue                      # repo does not use this process
  if ! reason="$(bash "$script" check "$target" 2>&1)"; then
    echo "No work without a taken issue (CLAUDE.md, \"Process\"). $reason" >&2
    exit 2
  fi
done
exit 0
