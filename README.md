# Bergwacht

**A post-quantum payment rollup on QoreChain: public settlement, sealed payment instructions, an always-on watchtower.**

*Bergwacht* is Swiss German for mountain rescue: the people who watch the mountain so nobody falls
off it unseen. Here the mountain is a rollup.

Built for **Build Before Q-Day: The QoreChain Developer Fest**, category **Protocol Builders**.
Testnet only (`qorechain-diana`).

<!-- TESTNET-ADDRESSES -->

## The problem

Businesses want rollups for payments: cheap, fast, settled on a secure L1. They cannot put
invoices, bank details and counterparty names on a public chain, and anything encrypted today
with classical key exchange can be stored and decrypted after Q-Day ("harvest now, decrypt
later"). Making the whole rollup private breaks the thing that keeps it honest: anyone must be able
to re-execute it and prove fraud.

## The idea

Split every payment into what must be public and what must stay private, and post both to the
same inbox on QoreChain:

| | Public: the L2 transaction | Private: the sealed instruction |
|---|---|---|
| Contains | amount, L2 accounts, nonce | invoice ref, memo, bank details, payee name |
| Protected by | ML-DSA-44 signature (qledger-v1) | ML-KEM-1024 envelope to payer, payee, auditor |
| Used for | re-execution, fraud proofs, withdrawals | reconciliation and audit |
| Effect on the state root | yes | none: execution skips it |

Both posts are **two messages of one QoreChain transaction**, hybrid-signed (secp256k1 +
ML-DSA-87) by the payer's wallet. They land atomically, from the same poster, at consecutive inbox
sequences, so an instruction cannot be attached to someone else's payment. The batch's `data_hash`
commits to the sealed post, so the chain keeps it available and ordered next to the payment.

```
 Ana's wallet ── one hybrid-signed tx ──▶ rollup inbox on QoreChain (based sequencing)
                 ├ post #n   sealed instruction  (ML-KEM-1024 → Ana, Ben, auditor)
                 └ post #n+1 L2 transfer          (ML-DSA-44)
                                                       │
 operator ── re-executes inbox ── submitBatch ────────▶│ state root + withdrawals root,
                                  (anchor ML-DSA-87)   │ 1-hour challenge window
                                                       │
 watchtower ── reads the same inbox from the chain ────┤ re-executes on its own state
            ├ wrong root?  → fraud proof → challengeBatch → batch rejected, bond slashed
            └ every payment sealed and open to the auditor's on-chain key?  → coverage report
                                                       │
 auditor ── opens every instruction ── reconciles amount, payee, tx hash, poster
 anyone  ── withdraw with a Merkle proof · build/verify a settlement receipt
```

## What QoreChain features it uses

- **`rdk` module, optimistic `qledger-v1` rollup with based sequencing**: create, bond, deposit,
  post, `submitBatch`, `challengeBatch`, `executeWithdrawal`.
- **ML-DSA-87** on every QoreChain transaction (hybrid signing) and on every batch anchor.
- **ML-DSA-44** for L2 accounts inside the rollup.
- **ML-KEM-1024 KEM registry** (`registerKemKey`, `getKemKey`) as the public phone book, and the
  RDK's `sealEnvelope` / `openEnvelope` for the instructions.
- **Settlement receipts** (`buildSettlementReceipt`, `verifySettlementReceipt`).
- **Fraud proofs** (`buildQledgerFraudProof`, `checkQledgerFraud`) and Merkle withdrawal proofs.

## Category requirements → where they are

| Protocol Builders requirement | In Bergwacht |
|---|---|
| ML-DSA-signed batches | `bergwacht batch`: the RDK signs each batch anchor with ML-DSA-87; every tx is hybrid-signed |
| Withdrawal | `bergwacht exit` (L2 withdrawal + sealed reason) → `bergwacht withdraw` (Merkle proof; second try refused) |
| Verified settlement receipt | `bergwacht receipt` builds and verifies one against the chain; `evidence/` holds them; `bergwacht verify <file>` |
| Watchtower | `bergwacht watch`: independent re-execution ([`src/watchtower.mjs`](src/watchtower.mjs)), fraud proof + retry, dual-axis dashboard, sealed-coverage monitoring |
| Instant exit (vault) | `BergwachtExitVault` + inbox attestations ([`src/instant-exit.mjs`](src/instant-exit.mjs)); LP fastexit remains the live path until vault deploy |
| ML-KEM data protection | [`src/sealed.mjs`](src/sealed.mjs): ML-KEM-1024 sealed instructions in the inbox, keys from the on-chain registry |
| Threat model | [`THREAT_MODEL.md`](THREAT_MODEL.md) |

## What is new compared with QoreChain's Workshop 4

Workshop 4 shows the rollup lifecycle (create, batch, withdraw, receipt, one fraud). Bergwacht keeps
that lifecycle and adds:

| Bergwacht | Workshop 4 |
|---|---|
| Sealed payment instructions in the inbox (ML-KEM-1024 to payer, payee, auditor), keys from the on-chain KEM registry | plain L2 transfers only |
| Binding rules: atomic [instruction, tx] pair + wallet↔L2 **link posts** (ML-DSA-44) + executed-only; replay and front-running tested | — |
| Watchtower with its **own replay** (persisted, incremental), both roots checked, proof checked locally before challenging; runs on any based rollup | one manual replay of one batch |
| Inbox index that reads each post once and checks every range against the chain's accumulator (minutes → seconds on busy rollups) | `fetchQledgerEntries` re-downloads the whole inbox per call |
| **Disclosure ticket**: open ONE payment for a regulator, verified against the chain, no key handed over | — |
| **Crypto-agility drill**: rotate the auditor's ML-KEM key; watchtower flags payments sealed to the retired key | — |
| **Q-Day drill**: stolen secp256k1 moves nothing; classical twins attest/pay; real contracts use `pqcVerify` | — |
| **Instant exit vault** (CREATE2 repayment + ML-DSA-87 quorum `front`/`sweep`) | EVM `BergwachtExitVault` |
| Runs on our own rollup **or as an app layer on any based qledger-v1 rollup** (`bw use <id>`) | own rollup |
| Dashboard: the same inbox in public view and auditor view | CLI only |

## Run it

Requirements: Node.js 20+, test QOR (the operator needs ~12,100: rollup stake 10,000, submitter
bond 1,000, fees).

```sh
npm install
npm test                                   # offline tests: sealing, binding, execution ignores sealed posts

alias bw="node bin/bergwacht.mjs"
bw init                                    # operator, watcher, auditor, ana, ben (keys in ~/.config/bergwacht, 0600)
# fund the operator (faucet / fest grant), then:
bw fund                                    # fee money for the other accounts
bw keys                                    # auditor, ana, ben publish ML-KEM-1024 keys on chain
bw create                                  # rollup: optimistic, qledger-v1, based; bond the submitter
bw deposit ana 3 && bw deposit ben 1

bw watch                                   # in a second terminal: the watchtower
npm run dashboard                          # in a third: http://127.0.0.1:8787

bw pay ana ben 0.75 --ref INV-2026-0042 --memo "12 wheels Gruyere AOP, net 30"
bw exit ben 0.25 --ref W-0007 --memo "payroll top-up"
bw peek                                    # what the public sees
bw audit                                   # what the auditor sees, reconciled
bw batch                                   # settle on QoreChain
# after the 1-hour challenge window:
bw withdraw 0 0                            # Merkle proof; a second try is refused
bw receipt 0                               # settlement receipt, verified, saved to evidence/

bw pay ana ben 0.1 --ref INV-2026-0043
bw cheat [--lie stateRoot|withdrawalsRoot] # operator lies; watchtower proves + challengeBatch
npm run demo:fraud                         # ≤60s offline twin → evidence/fraud-drill.json
```

`bw demo` runs pay → exit → peek → audit → batch → status in one go.

## Layout

```
bin/bergwacht.mjs     CLI: every command above
src/sealed.mjs        sealed instructions: seal, parse, open, pair with their L2 tx
src/watchtower.mjs    independent re-execution and fraud proofs
src/inbox.mjs         reading the based inbox back from QoreChain
src/lib.mjs           accounts, hybrid-signing RDK clients, state, event log
src/wallet.mjs        multi-message hybrid transactions (the atomic pair), bank sends
src/server.mjs        local dashboard API (127.0.0.1 only)
web/index.html        dashboard: batches, watchtower log, inbox in public and auditor view
test/                 node:test suite (offline)
evidence/             settlement receipts anyone can verify
THREAT_MODEL.md       assets, actors, 11 threats, residual risks
```

## For jurors (two minutes)

```sh
npm test               # offline: sealing (v1+v2 payerSig), binding, alerts, disclosure
npm run redteam        # attack table → redteam/RESULTS.md
npm run judge          # Protocol Builders checks against the chain + evidence/ (no key)
npm run evidence-check # shape/offline pass over evidence/
npm run archive        # corpus of final-batch settlement receipts → evidence/receipts/
npm run metrics        # docs/metrics.json snapshot
npm run cbom           # production contracts: no classical signature checks
npm run compile        # BergwachtSettlement + ClassicalSettlement (demo twin)
npm run public-verify  # zero-install outsider PASS/FAIL (REST + evidence)
npm run bytecode-pin   # on-chain settlement bytecode vs local artifact
npm run redteam:eth    # EVM ABI attack table (add --live + BERGWACHT_* addrs)
```

`bergwacht finality` shows each sealed payment as **determined → settled / disputed**.
`bergwacht data-receipt <seq>` proves a ciphertext sits in a final batch.
`bergwacht disclose` also writes a `*-tampered.json` that `check-ticket` must refuse.
Dashboard (`npm run dashboard`) has inbox alerts + a paste-to-verify forge panel for settlement receipts.

## Honest limits

- Amounts and the L2 transaction graph are public by design; that is what makes fraud proofs
  possible. Hiding them needs zk settlement (QoreChain's `encapsulated` mode).
- A payment without a sealed instruction is *reported* by the watchtower, not *rejected* by the
  chain: `qledger-v1` cannot see instructions.
- Sealed posts must fit the inbox's 6 KiB limit: v1 (JSON) seals to payer+payee+auditor; v2
  (`bergwacht pay … --signed`) adds the payer's ML-DSA-44 over memo/ref and fits **one** ML-KEM
  recipient (the counterparty). Auditors still open via disclosure tickets.

## Credits

- The rollup lifecycle follows QoreChain's Workshop 4 example
  ([qorechain/build-before-qday](https://github.com/qorechain/build-before-qday), Apache-2.0).
- [`@qorechain/rdk`](https://www.npmjs.com/package/@qorechain/rdk) and
  [`@qorechain/sdk`](https://www.npmjs.com/package/@qorechain/sdk) (Apache-2.0), which use
  [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum) and
  [`@noble/ciphers`](https://github.com/paulmillr/noble-ciphers) (MIT).
- Built with AI assistance: see [`AI_USAGE.md`](AI_USAGE.md).

## License

Apache-2.0. See [`LICENSE`](LICENSE).
