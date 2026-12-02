# CLAUDE.md — how we build Bergwacht

Bergwacht: a post-quantum payment rollup on QoreChain with ML-KEM-sealed payment instructions and
a watchtower that re-executes every batch. Entry to "Build Before Q-Day: The QoreChain Developer Fest", Protocol
Builders track. Deadline: 2 Dec 2026, 23:59 UTC. Team: two students, each with Claude Code.

What the product does and why — `README.md`. Security claims — `THREAT_MODEL.md`. How AI is
used — `AI_USAGE.md`. Proof on chain — `evidence/`.

## Process

The same process our team runs at every hackathon, ported here in #13.

- **Every change is a GitHub issue.** One issue = one worktree = one branch = one PR.
  No issue yet → `bash scripts/issues.sh create "<title>" <body-file> [label]` from
  `.github/ISSUE_TEMPLATE/task.md`. This holds for a one-line doc fix too.
- **Take before you touch.** `bash scripts/issues.sh take <N> [topic]` assigns you, comments
  `▶ taken`, and opens `.claude/worktrees/<N>-<topic>` on branch `worktree-<N>-<topic>`. All work
  happens there; the main checkout stays on `main` and is never edited.
  The worktree's `node_modules` is a symlink to the main checkout's: never `npm ci` / `npm install`
  inside a worktree (the hook refuses it, #184); install once in the main checkout.
- **Enforced, not asked.** `.claude/hooks/check-issue.sh` (PreToolUse) refuses Edit/Write and
  `git commit` / `git push` outside the worktree of an open issue assigned to you;
  `.githooks/pre-commit` and `pre-push` do the same for humans (`npm run setup` once).
  `.claude/hooks/check-tests.sh` (Stop) does not let a turn end with red `npm test`.
- **Test first.** Red test → commit `test(#N): … — red` → code → green → commit `#N: …`.
  A bug fix starts with a test that reproduces it. Logic with branches, crypto or arithmetic gets
  a mutation pass: break it in 3–5 places, every break must turn a test red.
- **PR and review.** `gh pr create` with the template (`Closes #N`, the red commit, numbers).
  The `reviewer` agent — fresh context, diff only — gives `merge` / `rework`; merge only on
  `merge` and green CI (`.github/workflows/ci.yml` runs `npm test`). Two reworks in a row → `jury`
  arbitrates.
- **Issues are the shared channel.** Comment prefixes: `▶ taken` · `✅ done: <what>, PR #M` ·
  `➡ @who: <handover>` · `⛔ blocker: <what>`. Before compacting or ending a session:
  `bash scripts/issues.sh note <N> "<done>" "<next>" "<blocker|none>"`. Start of a session:
  `bash scripts/issues.sh board`.
- **`blocker` label** = risk to the demo or the submission; it goes before everything else.

## Agents (`.claude/agents/`)

| Agent | Role |
|---|---|
| `builder` | implements one issue in its worktree: red test → code → mutations → PR |
| `reviewer` | fresh-context review of every PR; verdict with file:line |
| `jury` | the strictest Protocol Builders judge; scores the repo from artifacts, 15 hard questions, arbiter |

Independent issues run as parallel `builder` agents, each in its own worktree. Research and
critique rounds (competitors, platform scouting, jury) run as parallel agents too; their output
becomes issues, not code.

## What only a human decides

1. Scope: which ideas become issues, and their order (the plan issue).
2. Anything external: wallets, funds, registrations, messages to organisers, mainnet.
3. What goes into the video and the submission form.

## Code rules

- Node ≥ 22 (CI runs 22), ES modules, no build step. Tests: `npm test` (`node --test test/*.test.mjs`), offline.
- `git add <explicit paths>`; no `-A`, amend, rebase or force-push (denied in settings).
- No keys, mnemonics or `.env` in git. Testnet numbers in docs come from `evidence/` or a command.
- README and `THREAT_MODEL.md` describe what the code does, updated in the same PR.
