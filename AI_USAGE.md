# AI usage

Bergwacht was built by a two-person student team working with an AI coding agent
(Claude Code, Claude Opus) as the main implementer. The humans set direction, made the
decisions, ran the testnet operations and reviewed the result; the agent did research,
planning, code, tests and documentation. This file states how that process was organised,
what each side did, and how the output was checked. Every claim below can be traced to the
GitHub issues and the commit history of this repository.

## The process

```
 research agents ──► prototype ──► parallel review round (4 agents) ──► human picks scope
                                                                              │
        ┌─────────────────────────────────────────────────────────────────────┘
        ▼
  GitHub issues with checklists ──► plan issue (order of work) ──► agent implements one
  (#1–#7, #9–#12)                    (#8)                          issue at a time
                                                                              │
        ┌─────────────────────────────────────────────────────────────────────┘
        ▼
  offline tests + replay against the live testnet ──► human runs the demo ──► commit
```

### 1. Research with dedicated agents

Before any code, separate web-fetch agents read the hackathon site, the rules and categories
of the "Build Before Q-Day" fest, the participant list, and every route to testnet funds other
than the web faucet. The main agent read QoreChain's SDKs straight from the installed packages
(`@qorechain/rdk` 0.9.0 type definitions and source, `@qorechain/sdk` 0.10.0) and the
Workshop 4 rollup example. The humans chose the Protocol Builders track from that research.

### 2. Prototype

The first commits (skeleton, sealed instructions over ML-KEM-1024, a first watchtower, PQC key
registration, the binding rules) were a working prototype to have something concrete to
attack.

### 3. Multi-agent review round

The team then ran four agents in parallel, each with its own role and brief:

| Agent | Brief |
|---|---|
| Competitor analyst | Every other Protocol Builders entry: what they ship, where they are weak |
| Platform capability scout | QoreChain features (PQC precompiles, EVM windows, KEM registry, based rollups) no one else uses |
| Strictest juror | Score the repository as the hardest judge on the panel and list what would lose points |
| Adjacent-fields strategist | Ideas from payments compliance, market making and incident response |

The juror scored the prototype 69/100 and listed concrete defects (withdrawals-root check,
marking a batch done before it was verified, local nonce counter, no replayer tests). The
other three produced the feature candidates: disclosure tickets for a regulator, a Q-Day
drill, auditor key rotation, a network-wide watchtower, an EVM settlement verifier on
`pqcVerify`, a fast exit through a liquidity provider. The humans decided which of these go in.

### 4. Issue-driven implementation

The decisions became GitHub issues, each with a checklist of acceptance items:

- #1 fixes from the juror review, item by item
- #2–#6, #9–#12 one feature each (shared rollup mode, Q-Day switch, disclosure ticket,
  crypto-agility drill, network watchtower, Solidity settlement verifier, fast exit,
  network health board, payment lifecycle)
- #7 the submission checklist against the deadline
- #8 the plan: the order of work and the blockers on the human side

The agent then worked through the plan one issue at a time, each landing as its own commit
("Binding hardened…", "Replay-based watchtower…", "BergwachtSettlement…", "Fast exit through
an LP…", "Network board…"). The threat model and README were updated in the same pass so the
documents state what the code does, not what was planned.

### 5. Verification on every step

The agent was not trusted on its own word; each step had to pass checks that do not depend on
the agent:

- `npm test`: 132 offline tests as of this PR (`npm test | grep tests`), including adversarial ones (front-running, replayed and
  re-paired posts, tampering, outsiders trying to open a sealed instruction, identical state
  roots with and without sealed posts).
- Live testnet: the watchtower re-executes other teams' rollups and must reproduce the chain's
  roots byte for byte. On the last run it re-executed 13 rollups, 363 batches, 0 mismatches.
- Measurements over assumptions: when the first design (an ML-DSA-44 signature inside the
  envelope) came out at 10.2 KB, over the 6 KiB inbox limit, the agent measured it, reported
  it and replaced it with the two-message binding.
- Source over documentation: the threat model's claims about the envelope format were checked
  against the RDK's `sealEnvelope` source.
- The humans checked the live testnet runs before they went into the video.

### 6. Workflow from #13 on: issue → worktree → red test → PR → reviewer agent

From #13 on, the project runs the workflow our team uses at every hackathon. The rules are in
`CLAUDE.md`; the parts below marked *enforced* are checked by code in the repository, the rest
is followed by rule and visible in the GitHub history.

- **No work without a taken issue** (*enforced*). `scripts/issues.sh take <N>` assigns the
  issue and opens a dedicated git worktree on branch `worktree-<N>-<topic>`. A Claude Code
  PreToolUse hook (`.claude/hooks/check-issue.sh`) refuses Edit/Write tool calls, and
  `git commit` / `git push` in shell commands (including `cd … &&` and subshells), outside the
  worktree of an open issue assigned to the person running the agent; it fails closed on
  unreadable input. Git hooks in `.githooks/` refuse commits and pushes for humans the same way, once enabled
  with `npm run setup`.
  It guards the agent's normal tools, not every possible shell write (`sed -i` is not checked).
- **Test first, visible in history** (by rule). Each issue lands as a `test(#N): … — red` commit
  followed by the code that turns it green. #13 itself: `fb75929` holds 10 tests of which 9
  failed before any implementation existed; one more test came with the code. The reviewer
  agent's findings on PR #14 came back the same way: 3 red tests first (`150d20e`), then the fix.
- **Mutation pass** (reproducible): `bash scripts/mutations.sh` breaks the guard in 9 ways
  (closed issue, foreign assignee, any branch, unreadable gh answer, ignored `cd`, ignored
  subshell, unexpanded `~`, unchecked `git commit`, malformed input) and checks that the tests turn red; all 9
  are caught.
- **Green tests** (*enforced*). A Stop hook (`.claude/hooks/check-tests.sh`) does not let the
  agent end a turn with red `npm test`; CI (`.github/workflows/ci.yml`) runs `npm test` on
  every PR and on `main`. CI caught a real bug on its first run: `node --test test/` fails on
  Node 22.
- **`main` is protected** (*enforced*, GitHub branch protection): changes land only
  through a pull request with green CI, the rule applies to admins too, force-push and deletion
  are off.
- **Three agent roles** in `.claude/agents/`: `builder` (one issue in its worktree, parallel
  across independent issues), `reviewer` (fresh context, sees only the diff and the issue,
  verdict with file:line; PRs are merged on its `merge` verdict, by rule), `jury` (the
  strictest Protocol Builders judge, scores the repo from artifacts and arbitrates disputed
  reviews). On PR #14 the reviewer returned `rework` with 2 blocking and 8 non-blocking
  findings. The 2 blocking and 6 of the 8 non-blocking ones
  were fixed in the same PR; 2 were declined, with the reasons in a PR comment. Round 2 left one
  wording issue, fixed before merge.
- **Issues are the agents' shared memory**: progress notes (`done / next / blocker`) before a
  context compaction or the end of a session, so the next agent or teammate picks up from the
  issue, not from a chat log.
- **Issue audit.** After the switch, an agent checked every checklist item of #1–#12 against
  the code, tests and `evidence/`. Only verified items are ticked (the reviewer of PR #19
  caught one partial item ticked by mistake, now unticked); every issue with a checklist (#8 is
  the plan, without one) has a comment with file:line proof and the commits that implemented it. Items that are not done stay open
  rather than being closed as done, and the two defects the audit found became #16 and #17.

### 7. Reviews that caught real bugs

These product bugs were found or confirmed by a review agent before merge (one, #28, came from the
issue audit). The commits are cited as they are, so `git show` can check every row. Where a red
test sits inside a merge commit, or a fix has no test, the row says so.

| PR | What was caught | Commits |
|---|---|---|
| #33 | The rejected-batch cache in the watchtower hid a second rejection under the same index. The reviewer checked on testnet that the chain reuses a rejected index for the resubmission, and refused the builder's claim that the cache "only saves fetches" | red `34b2eed` → fix `2b0ce9c` |
| #30 | A sync with no callback could swallow a fraud report. `Replayer.sync` is now serialised, and what was reported is tracked apart from the verdicts | red test added in merge `89238fe` (at that commit it fails on a missing test hook, not yet on the bug) → fix `1032e68` |
| #27 | The take-over log said the watchtower's batches carried an ML-DSA-87 anchor. On chain that anchor is null, because the RDK (in `"auto"` mode) signs an anchor only when the sender is the rollup creator. The batches are now logged as unanchored (THREAT_MODEL T18) | fix only, in merge `6e603b3`; no test |
| #25 | The CBOM guard was turned into an allowlist, so ML-KEM-512 cannot sit next to the listed ML-KEM-1024 unnoticed. The review also corrected the NIST security levels for AES-256 (1 → 5) and HKDF (2 → 5) | allowlist guard and its tests `b714f89`; `cbom.json` fixes `69d051d`, `768ea3f` |
| #28 | `settle` attested batches that were not final, contrary to THREAT_MODEL T16. The issue audit found it; the reviewer confirmed the guard against the live status strings | red `7af6931` (module missing) → fix `d658d71` |

## What the AI did

- Research: rules, competitors, platform capabilities, SDK source.
- Found the property the design rests on by reading `executeQledger`: qledger-v1 execution
  skips any inbox post that is not a well-formed L2 transaction, so sealed instructions share
  the inbox without changing the state root or breaking fraud proofs.
- Found that the RDK's generic `transitionRootValidator` flags honest qledger-v1 batches as
  invalid on the testnet, confirmed that a local `executeQledger` replay matches the chain's
  roots on live rollups, and built the watchtower on that replay instead.
- Wrote the code (`bin/`, `src/`, `web/`, `contracts/`), the tests, the README, the threat
  model, the issues and the plan.

## What the humans did

- Chose the hackathon, the track and the goal; decided which ideas from the review round go in
  and in what order.
- Registration, team, wallets, testnet funding and contact with the organisers.
- Checked the live testnet runs, reviewed the design, the product framing and the video.

## What we did not do

- Before #13 (the first night of the hackathon), tests were written alongside the code in the
  same commit, not strictly test-first, and the agent committed to `main` without pull
  requests once the checks above passed. The enforced workflow in section 6 applies from #13
  on; the git history shows where the switch happened.
