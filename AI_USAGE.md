# AI usage

Bergwacht was built with an AI coding agent (Claude Code, Claude Opus) working in the
repository next to a human developer. This file states what the AI did, what the human did, and
how the output was checked.

## What the AI did

- Read QoreChain's SDKs from the installed packages (`@qorechain/rdk` 0.9.0 type definitions and
  source, `@qorechain/sdk` 0.10.0) and the Workshop 4 rollup example to learn the `rdk` module.
- Found the property the design rests on by reading `executeQledger`: qledger-v1 execution skips
  any inbox post that is not a well-formed L2 transaction. That lets sealed instructions share
  the inbox without changing the state root or breaking fraud proofs.
- Measured the first design (instruction with an ML-DSA-44 signature inside the envelope:
  10.2 KB, over the 6 KiB inbox limit) and replaced the signature with the atomic
  same-poster, two-message transaction binding described in the README and threat model.
- Wrote the code (`bin/`, `src/`, `web/`), the tests, the README and the threat model.
- Found that the RDK's generic `transitionRootValidator` flags honest qledger-v1 batches as
  invalid on the testnet, confirmed that a local `executeQledger` replay reproduces the chain's
  roots byte for byte on live rollups, and wrote the watchtower around that replay instead.

## What the human did

- Chose the hackathon category and the goal (a Protocol Builders entry), registered, handled
  wallet and funding steps, and ran the demo on the testnet.
- Reviewed the design and the product framing.

## How the output was checked

- `npm test`: offline tests for sealing, opening by each recipient, refusal for outsiders,
  tamper detection, binding to the rollup id, front-running and pairing rules, and identical
  state roots with or without sealed posts.
- The watchtower was run read-only against other teams' live testnet rollups; every batch it
  re-executed matched the published roots.
- The threat model's statements about the envelope format were checked against the RDK's
  `sealEnvelope` source (fresh content key, AES-256-GCM with the header as associated data,
  per-recipient key wrap from the ML-KEM-1024 shared secret bound to chain, rollup, epoch and
  member).
