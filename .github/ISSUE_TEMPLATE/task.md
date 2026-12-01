---
name: Task
about: One issue = one worktree = one PR (CLAUDE.md, "Process")
title: ""
labels: []
---

**Goal:** <what the user, the jury or the chain gets>
**Depends on:** #… (or none)
**Complexity / builder model:** <low → sonnet | high → opus>, because <one phrase>

## Acceptance (each one a command and its expected result)

- [ ] failing test first: `node --test test/<file>.test.mjs` red, then green
- [ ] `npm test` green
- [ ] on chain, if it touches the testnet: command → tx hash / batch / root in `evidence/`
- [ ] README / THREAT_MODEL.md updated in the same PR if behaviour changed

## Files

- <bin/, src/, contracts/, web/, test/>
