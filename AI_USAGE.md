# AI usage

Bergwacht was built by a two-person student team for
**Build Before Q-Day: The QoreChain Developer Fest** (Protocol Builders, and the
**Best AI-Native Build** special award). Most lines of code in this repository
were typed by an AI coding agent (Claude Code, Claude Opus / Sonnet by role;
the teammate also used Cursor — 23 of that person's commits on `main` carry
`Co-authored-by: Cursor`, `git log --grep="Co-authored-by: Cursor"`). That is
implementation volume, not ownership of the product.

**Humans owned the architecture and the judgement.** The public/sealed payment
split, the binding rules (T6), the watchtower's own replay (not the operator's
word), solvency as a separate alarm, which critique ideas ship and in what
order, every wallet and testnet action that needs a real key, the demo and the
submission form — those calls are human. Agents draft options, write the code
under gates, and stop when a decision is about money, public wording or access
not yet given. This file is the disclosure the award asks for: the
**workflow**, the **generated work**, and the **human contribution**. Every
number below comes from a command, a commit, an issue or a file in `evidence/`
— not from prose alone.

What separates this from "we handed the repo to a model" is twofold:
**architecture stays with the team**, and **the process is code**. Agents
cannot talk their way past the gates. Hooks refuse edits outside a taken
issue's worktree, refuse ending a turn with a red `npm test`, and a mutation
script breaks the guard twelve ways to prove the refusals still fire. A
fresh-context reviewer agent sees only the diff. A jury agent scores the repo
from artifacts. Issues are the shared memory between sessions, so progress
survives context compaction.

```
 research agents ──► prototype ──► parallel critique (4 agents) ──► humans pick scope
                                                                              │
        ┌─────────────────────────────────────────────────────────────────────┘
        ▼
  GitHub issues + checklists ──► plan issue (#8) ──► builder agent (one issue /
  worktree / branch / PR) ──► red test commit ──► code ──► mutations ──► CI
                                                                              │
        ┌─────────────────────────────────────────────────────────────────────┘
        ▼
  reviewer agent (fresh context, diff only) ──► merge | rework | jury arbiter
                                                                              │
        ┌─────────────────────────────────────────────────────────────────────┘
        ▼
  offline suite + live testnet replay ──► humans check demo / video / funds
```

## Principles

1. **Humans own architecture; agents implement.** The protocol shape (what is
   public vs sealed, how an instruction binds to a payment, how fraud is
   proved, what is in or out of scope), the track, product framing, which
   critique ideas ship, order of work, wallets, funds, organiser contact and
   the submission form are human. Agents propose options and write the
   implementation under those decisions — they do not set the architecture by
   defaulting into a merge.
2. **Nothing is true because an agent said it.** Chain facts are read from the
   live testnet or from installed package source (`@qorechain/rdk`,
   `@qorechain/sdk`). Docs numbers come from a command or from `evidence/`.
3. **No AI in the product's verdicts.** Sealing, binding, replay, fraud proofs,
   settlement checks and the watchtower are deterministic code. An LLM never
   decides whether a batch is honest, whether a ticket opens, or whether an
   anchor verifies. That keeps results reproducible and free of hallucinated
   "security".
4. **Secrets never enter a prompt.** Mnemonics, operator keys and `.env` stay
   gitignored and are typed by a human into wallets and local files. Agents
   may run commands that *use* keys the human already placed on disk; they do
   not invent or paste them.
5. **Every change is an issue.** One issue = one worktree = one branch = one
   PR. This holds for a one-line doc fix. Progress notes live on the issue, not
   in a chat log the next session cannot see.

## The agent factory

Three standing roles live in [`.claude/agents/`](.claude/agents/) and are
invoked as separate sessions. They do not share memory with each other; they
talk through the repository, the issue and the PR.

| Role | Model (default) | Mandate | May write? |
|---|---|---|---|
| `builder` | Sonnet (Opus when the issue says complexity high) | One taken issue in its worktree: red test → code → green → mutations → PR with `Closes #N` | Yes, only inside that worktree |
| `reviewer` | Opus | Fresh context. Sees `git diff origin/main...HEAD`, the issue and the rules. Verdict `merge` / `rework` / `reject` with `file:line`. Mode `decision` for disputed design calls | No |
| `jury` | Opus | Scores the repo from artifacts only (mode 1); 15 hard rehearsal questions (mode 2); arbitrates after two `rework`s in a row (mode 3) | No |

Independent issues run as **parallel `builder` agents**, each in its own
worktree. Research and critique rounds (competitors, platform scouting, a
strict juror, adjacent fields) also run as parallel agents; their output
becomes issues, not unreviewed merges to `main`.

### Mechanical gates agents cannot talk past

| Gate | Where | What it does |
|---|---|---|
| Issue / worktree guard | `.claude/hooks/check-issue.sh` (PreToolUse) + `.githooks/pre-commit` / `pre-push` | Refuses Edit/Write and `git commit` / `git push` (including `cd … &&` and subshells) outside the worktree of an open issue assigned to the person running the agent. Fails closed on an unreadable `gh` answer. Humans get the same refusal after `npm run setup`. |
| Green tests before stop | `.claude/hooks/check-tests.sh` (Stop) | Does not let an agent end a turn with a red `npm test`. |
| CI | `.github/workflows/ci.yml` | Runs `npm test` on every PR and on `main`. First CI run caught a real bug: `node --test test/` fails on Node 22. |
| Branch protection on `main` | GitHub settings (not a file in the repo) | Changes land only through a PR with green CI; applies to admins; force-push and deletion are off. Check with `gh api repos/M1hairu/Switzerland_hack/branches/main/protection` when authenticated as a maintainer. |
| Process mutations | `bash scripts/mutations.sh` | Breaks the issue guard in 12 ways (closed issue, foreign assignee, any branch, unreadable `gh`, ignored `cd`, ignored subshell, unexpanded `~`, unchecked `git commit`, malformed input, `npm ci` allowed on the shared `node_modules`, `npm ci` not recognised, `(cd … && npm ci)` not recognised). All 12 must turn the tests red. |
| Security mutations | `bash scripts/mutations-security.sh` | Breaks `pairInstructions` (each of its 7 rules off, plus rule order), the payer-signature check, the challenge gates (proof, window, already rejected, no fraud, failed send, retry) and the watchtower root comparison and rejected-batch skip in 20 ways. All 20 must turn the tests red. |
| Logic mutations | by rule on crypto / binding / arithmetic | Break the implementation in 3–5 places; every break must turn a test red. A surviving mutation is a missing test. |

The PreToolUse guard covers the agent's normal tools, not every possible shell
write (`sed -i` is not checked). That limit is stated so the claim stays
honest.

### Issues as shared memory

Before compacting context or ending a session the agent leaves a structured
note on the issue:

```sh
bash scripts/issues.sh note <N> "<done>" "<next>" "<blocker|none>"
```

Comment prefixes the team uses: `▶ taken` · `✅ done: …, PR #M` ·
`➡ @who: …` · `⛔ blocker: …`. The board (`bash scripts/issues.sh board`) is
the start of every session. The next agent or teammate picks up from the
issue, not from a chat transcript.

## Lifecycle

### 1. Research with dedicated agents

Before any product code, separate web-fetch agents read the fest site, the
rules and categories, the participant list, and every route to testnet funds
other than the web faucet. The main agent read QoreChain's SDKs from the
installed packages (`@qorechain/rdk` 0.9.0 type definitions and source,
`@qorechain/sdk` 0.10.0) and the Workshop 4 rollup example. The humans chose
the Protocol Builders track from that research.

### 2. Prototype worth attacking

The first commits — skeleton, sealed instructions over ML-KEM-1024, a first
watchtower, PQC key registration, binding rules — were a working prototype so
the critique round had something concrete to score and break.

### 3. Parallel critique round (four agents)

| Agent | Brief |
|---|---|
| Competitor analyst | Other Protocol Builders entries: what they ship, where they are weak |
| Platform capability scout | QoreChain features (PQC precompiles, EVM windows, KEM registry, based rollups) unused by others |
| Strictest juror | Score the repository as the hardest judge on the panel; list what loses points |
| Adjacent-fields strategist | Ideas from payments compliance, market making and incident response |

The juror agent listed concrete defects that then became checklist items
(withdrawals-root check, marking a batch done before it was verified, local
nonce counter, no replayer tests) — visible afterwards as issue #1 and the
commits that closed it. The other three agents produced feature candidates:
disclosure tickets for a regulator, a stolen-key probe, auditor key rotation, a
network-wide watchtower, an EVM settlement verifier on `pqcVerify`, a fast
exit through a liquidity provider. **The humans decided which of these go
in.**

### 4. Issue-driven implementation

Decisions became GitHub issues with acceptance checklists:

- #1 — juror fixes, item by item
- #2–#6, #9–#12 — one feature each (shared rollup, Q-Day switch, disclosure
  ticket, crypto-agility drill, network watchtower, Solidity settlement
  verifier, fast exit, network health board, payment lifecycle)
- #7 — submission checklist against the deadline
- #8 — the plan: order of work and human-side blockers

Later issues (#13 onwards) encode the factory itself and the product work that
followed it. The threat model and README are updated in the same PR as the
code, so the documents state what the code does, not what was planned.

### 5. Verification that does not depend on the agent's word

- **`npm test`**: offline suite (`node --test test/*.test.mjs`), including
  adversarial cases (front-running, replayed and re-paired posts, tampering,
  outsiders trying to open a sealed instruction, identical state roots with
  and without sealed posts). Count as of this file: run `npm test` and read
  the `ℹ tests` line (221 when this rewrite was written).
- **Live testnet**: the watchtower re-executes every based qledger rollup whose
  history the node still serves (up to 6,000 posts) and must reproduce the chain's roots byte for
  byte. Snapshot in [`evidence/network-board.json`](evidence/network-board.json)
  (height 11114149, 2026-12-01 23:22 UTC): 14 rollups with batches, **378**
  batches verified, **0** fraud; 8 of 23 skipped (2 not based, 5 with history
  pruned by the node, 1 over 6,000 posts).
- **Measure, then redesign**: the first envelope design put an ML-DSA-44
  signature inside and came out at 10.2 KB, over the 6 KiB inbox limit. The
  agent measured it, reported it and replaced it with the two-message binding.
- **Source over marketing docs**: threat-model claims about the envelope
  format were checked against the RDK's `sealEnvelope` source.
- **Humans** checked live testnet runs before they went into the video.

### 6. Enforced workflow from #13: issue → worktree → red test → PR → reviewer

From #13 on, the project runs the workflow the team uses at every hackathon.
The rules are in [`CLAUDE.md`](CLAUDE.md). Parts marked *enforced* are checked
by code in this repository; the rest is followed by rule and visible in GitHub
history.

- **No work without a taken issue** (*enforced*).
  `bash scripts/issues.sh take <N> [topic]` assigns the issue, comments
  `▶ taken`, and opens `.claude/worktrees/<N>-<topic>` on branch
  `worktree-<N>-<topic>`. The main checkout stays on `main` and is not edited.
- **Test first, visible in history** (by rule). Each issue lands as a
  `test(#N): … — red` commit, then the code that turns it green. #13 itself:
  `fb75929` holds 10 tests of which 9 failed before any implementation
  existed. Reviewer findings on PR #14 came back the same way: 3 red tests
  first (`150d20e`), then the fix.
- **Mutations** — process guard via `scripts/mutations.sh` (12/12 killed); security code via
  `scripts/mutations-security.sh` (20/20 killed: binding rules, payer signature, challenge gates,
  watchtower root comparison); per-issue logic mutations as above.
- **Three agent roles** — `builder` / `reviewer` / `jury` as in the table.
  On PR #14 the reviewer returned `rework` with 2 blocking and 8 non-blocking
  findings. The 2 blocking and 6 of the 8 non-blocking ones were fixed in the
  same PR; 2 were declined, with reasons in a PR comment. Round 2 left one
  wording issue, fixed before merge.
- **Issue audit.** After the switch, an agent checked every checklist item of
  #1–#12 against the code, tests and `evidence/`. Only verified items stay
  ticked (the reviewer of PR #19 caught one partial item ticked by mistake,
  now unticked). Every issue with a checklist has a comment with `file:line`
  proof and the commits that implemented it. Incomplete items stay open. Two
  defects the audit found became #16 and #17.

### 7. Reviews that caught real product bugs

These were found or confirmed by a review agent before merge (one, #28, came
from the issue audit). Commits are cited so `git show` can check every row.
Where a red test sits inside a merge commit, or a fix has no test, the row
says so.

| PR | What was caught | Commits |
|---|---|---|
| #33 | The rejected-batch cache in the watchtower hid a second rejection under the same index. The reviewer checked on testnet that the chain reuses a rejected index for the resubmission, and refused the builder's claim that the cache "only saves fetches" | red `34b2eed` → fix `2b0ce9c` |
| #30 | A sync with no callback could swallow a fraud report. `Replayer.sync` is now serialised, and what was reported is tracked apart from the verdicts | red test added in merge `89238fe` (at that commit it fails on a missing test hook, not yet on the bug) → fix `1032e68` |
| #27 | The take-over log said the watchtower's batches carried an ML-DSA-87 anchor. On chain that anchor is null, because the RDK (in `"auto"` mode) signs an anchor only when the sender is the rollup creator. The batches are now logged as unanchored (THREAT_MODEL T18) | fix only, in merge `6e603b3`; no test |
| #25 | The CBOM guard was turned into an allowlist, so ML-KEM-512 cannot sit next to the listed ML-KEM-1024 unnoticed. The review also corrected the NIST security levels for AES-256 (1 → 5) and HKDF (2 → 5) | allowlist guard and its tests `b714f89`; `cbom.json` fixes `69d051d`, `768ea3f` |
| #28 | `settle` attested batches that were not final, contrary to THREAT_MODEL T16. The issue audit found it; the reviewer confirmed the guard against the live status strings | red `7af6931` (module missing) → fix `d658d71` |

## Generated work

Agents produced most of the *files* under the workflow above and the gates —
as implementation of architecture the humans had already locked, not as a
substitute for that lock:

- **Runtime**: `bin/bergwacht.mjs`, `src/` (sealing, binding, replay,
  watchtower, settlement, compliance / Travel Rule, fast exit, solvency,
  network board), `web/` dashboard, `contracts/` (BergwachtSettlement and
  related), `config/`, `redteam/`
- **Tests**: `test/*.test.mjs` — the offline suite run by `npm test` and by CI
- **Process machinery**: `scripts/issues.sh`, `scripts/mutations.sh`,
  `.claude/hooks/`, `.claude/agents/`, `.githooks/`, CI workflow, issue and PR
  templates, [`CLAUDE.md`](CLAUDE.md)
- **Security and disclosure docs**: [`THREAT_MODEL.md`](THREAT_MODEL.md), this
  file, README paths a judge can run, CycloneDX CBOM (`cbom.json`) with a
  guard test
- **Evidence**: `evidence/` receipts, tickets, fraud-drill outputs,
  `ONCHAIN.md` with explorer links
- **Issues and the plan**: the GitHub issues themselves (#1–#12 and the
  factory / product issues that followed), including the critique-round
  backlog

Agents also surfaced design-critical facts by reading code, not by guessing;
the humans decided what those facts meant for the product:

- From `executeQledger`: qledger-v1 execution skips any inbox post that is not
  a well-formed L2 transaction, so sealed instructions share the inbox without
  changing the state root or breaking fraud proofs — the property the product
  rests on.
- The RDK's generic `transitionRootValidator` flags honest qledger-v1 batches
  as invalid on the testnet; a local `executeQledger` replay matches the
  chain's roots on live rollups. The watchtower is built on that replay.

## Human contribution

This is the line that matters for "AI-native" vs "AI-did-it": **volume of
generated text is not the same as who designed the system.**

| Area | Humans | Agents |
|---|---|---|
| Architecture | Locked the protocol shape: public L2 settlement + ML-KEM-sealed instructions in the same based inbox; binding rules (T6); watchtower with its own replay and local proof check; solvency as a separate alarm; escape-hatch takeover; what stays out of scope (full amount privacy / zk) | Drafted alternatives, measured inbox size and RDK behaviour, implemented the chosen design |
| Scope | Chose the fest, the Protocol Builders track, the Bergwacht framing; decided which critique ideas ship and in what order; descoped items with reasons when the deadline forced it | Proposed options, scored the prototype, drafted the plan issue |
| Process | Insisted the factory be *enforced* (hooks, worktrees, reviewer-before-merge), not aspirational — so an agent cannot merge architecture by chatting | Implemented `issues.sh`, hooks, agents, mutations, CI |
| Product code | Reviewed design against the locked architecture; refused merges on `rework` | Wrote the implementation, tests and docs under that architecture |
| Testnet | Registration, team, wallets, funding, faucet / faucet alternatives, contact with organisers; every action that needs a real key | Drove scripts against keys the humans already placed; diagnosed chain behaviour from live reads |
| Demo / submission | What goes in the video and the submission form; checked live runs before recording | Drafted scripts, README judge path, evidence packaging |
| Judgement calls | Anything about money, public wording in the team's name, mainnet, or access not yet given | Escalate and stop |

## Where the AI was wrong (and how it was caught)

Recorded because this is the useful part of an AI-native disclosure:

- **Oversized first design.** ML-DSA-44 inside the envelope → 10.2 KB >
  6 KiB inbox limit. Caught by measurement before relying on it; replaced by
  two-message binding.
- **Trusting the generic RDK validator.** It marked honest qledger-v1 batches
  invalid. Caught by replaying live rollups; watchtower switched to
  `executeQledger` replay.
- **Claiming an ML-DSA-87 anchor on take-over batches.** On chain the anchor is
  null in `"auto"` mode when the sender is not the creator (PR #27 / T18).
  Caught by the reviewer against live chain state.
- **Cache that hid a second rejection.** Builder argued it "only saves
  fetches"; reviewer refused after checking index reuse on testnet (PR #33).
- **Partial checklist item marked done.** Issue audit / PR #19 reviewer;
  unticked; defects became #16 and #17.
- **CBOM security levels.** AES-256 and HKDF levels in `cbom.json` were wrong
  until the review on PR #25.
- **Early process debt.** Before #13, tests were written alongside code in the
  same commit and the agent committed to `main` once checks passed. The git
  history shows the switch; the enforced workflow applies from #13 on.

## Tools

| Tool | Role |
|---|---|
| Claude Code (Anthropic) — Opus / Sonnet by agent role | Research, design drafts, implementation, tests, docs, critique rounds, reviewer and jury sessions |
| Cursor (the teammate's editor and agent) | Part of the teammate's work (#56, #64–#110); 23 commits carry the `Co-authored-by: Cursor` trailer. PRs #111–#173 got the same fresh-context review verdict as the rest before merge; #50 is the exception described below |
| GitHub Issues + `scripts/issues.sh` | Task queue, assignment, worktree open, progress notes |
| Claude Code hooks + git hooks | Enforce worktree and green tests |
| GitHub Actions CI | Re-run `npm test` on every PR / `main` |
| QoreChain diana testnet + installed `@qorechain/*` packages | Ground truth for chain behaviour and SDK APIs |
| `evidence/` + README judge path | Numbers a juror can re-run without trusting chat |

## Where the git history shows it

Most commits do not say which tool wrote them. None on `main` carries a Claude Code trailer
(`Co-Authored-By: Claude`); 23 carry Cursor's (`Co-authored-by: Cursor`), all from the
teammate's Cursor sessions. The agent's work shows in other places, each countable:

```sh
git log origin/main -i --grep='Co-Authored-By: Claude' --oneline | wc -l   # 0
git log origin/main --grep='Co-authored-by: Cursor' --oneline | wc -l      # 23
git log origin/main --oneline | grep -c ' — red'                           # 152 red-first test commits
gh pr list --state merged --limit 500 --json comments \
  --jq '[.[] | select(any(.comments[]; .body | test("reviewer|verdict"; "i")))] | length'
                    # 122 of 125 merged PRs carry a reviewer comment
ls .claude/agents/*.md .claude/hooks/   # builder, reviewer, jury; check-issue.sh, check-tests.sh
```

The numbers are from 2 Dec 2026 (`origin/main` at `926df6d`; `npm test` with the #277 branch: 860 tests, 860 pass, 0 fail), and grow with every merge. Of the three
merged PRs the `gh` count misses, #213 and #214 have the reviewer's verdict in the PR body and the
comment on #169 opens with "Round 1: merge". The agent definitions in `.claude/agents/` and the hooks
in `.claude/hooks/` are the rules those sessions ran under.

## What we did not do

- Put an LLM inside the watchtower, the seal/open path, or settlement
  verification.
- Trust agent-written numbers in the README without a command or an
  `evidence/` file.
- Skip the reviewer on "small" PRs after #13.
- Keep that rule without exception. One PR broke it: #50 (the teammate's fraud-drill and exit-vault
  pack, about 5,700 lines) was merged without a reviewer verdict. A reviewer looked at it after
  the merge, and its findings were fixed in #58 (PR #63). Every other merged PR after #13 has a
  verdict on it (`gh pr list --state merged` plus its comments).
- Keep test-first without exception. One issue broke it: #260 (dashboard and verifier transitions).
  The code (`dc758d1`, written by Codex) was pushed before any test, so there is no red commit; the
  tests followed in `dd09d3d` and were checked by mutation instead (5 made, 1 survived at first, a
  test was added and killed it). The PR (#269) says so and the reviewer recorded the gap. #260 is
  the test-first exception; #50 (above) is the review exception.
- Make GitHub enforce the review. Branch protection requires a PR and green CI, but 0 approving
  reviews, so the reviewer agent's verdict is a PR comment we follow by rule, not a GitHub gate.
- Pretend the first night was already test-first with protected `main` — it
  was not; see the history around #13.

## How to check this file

```sh
npm test                                      # offline suite; read ℹ tests / pass / fail
bash scripts/mutations.sh                     # 12/12 process mutations killed
bash scripts/mutations-security.sh            # 20/20 security mutations killed
git log --oneline --grep='test(#'             # red-test commits visible in history
git show fb75929 --stat                       # #13 red tests before the guard existed
git show 34b2eed --stat && git show 2b0ce9c   # example: red → fix from the bugs table
node -e 'const j=require("./evidence/network-board.json"); \
  console.log(j.height, j.rows.filter(r=>r.batches>0).length, \
  j.rows.reduce((s,r)=>s+(r.verified||0),0), j.rows.reduce((s,r)=>s+(r.fraud||0),0))'
                                              # → height, rollups-with-batches, verified, fraud
gh pr view 14                                 # first reviewer rework round
gh pr view 33                                 # rejected-index cache catch
ls .claude/agents .claude/hooks .githooks
```

If a claim in this file cannot be shown by one of those, it does not belong
here.
