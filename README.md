# Bergwacht

**A post-quantum payment rollup on QoreChain: public settlement, ML-KEM-sealed payment instructions, and a watchtower that re-executes every batch. Anyone can run the checks without keys.**

![Bergwacht: a post-quantum payment rollup on QoreChain](media/cover.png)

- Live dashboard: https://bergwacht.nedovost.org (key-less public mode: re-executes every batch itself, so each ✓ is a replay by that server; counts the wrong roots the chain rejected from its `rdk_fraud_upheld` events, since a resubmission reuses the index; escrow = the chain's `deposit_pool`; L2 balances from the replayed ledger; anchored / unanchored per batch)
- Verify a receipt, ticket or proof bundle in your browser: https://bergwacht.nedovost.org/verify.html
- Demo video (170 s): https://bergwacht.nedovost.org/video/bergwacht-demo.mp4

*Bergwacht* is Swiss German for mountain rescue: the people who watch the mountain so nobody falls
off it unseen. Here the mountain is a rollup.

Built for **Build Before Q-Day: The QoreChain Developer Fest**, category **Protocol Builders**,
by a two-person team in about **1.5 days** (from empty repo to live `bergwacht-1` on Diana, sealed
payments, watchtower, EVM settlement and the ExitVault drills in `evidence/`).
Testnet only (`qorechain-diana`).

## The design

Businesses want rollups for payments: cheap, fast, settled on a secure L1. They cannot put
invoices, bank details and counterparty names on a public chain, and anything encrypted today
with classical key exchange can be stored and decrypted after Q-Day ("harvest now, decrypt
later"). Making the whole rollup private breaks the thing that keeps it honest: anyone must be able
to re-execute it and prove fraud.

**Bergwacht's split:** every payment is two posts in one hybrid-signed QoreChain transaction,
posted to the same based inbox.

| | Public: the L2 transaction | Private: the sealed instruction |
|---|---|---|
| Contains | amount, L2 accounts, nonce | RF creditor reference, memo, Travel Rule originator/beneficiary (IVMS101) |
| Protected by | ML-DSA-44 signature (qledger-v1) | ML-KEM-1024 envelope to payer, payee, auditor |
| Used for | re-execution, fraud proofs, withdrawals | reconciliation and audit |
| Effect on the state root | yes | none: execution skips it |

They land atomically, from the same poster, at consecutive inbox sequences, so an instruction
cannot be attached to someone else's payment. The batch's `data_hash` commits to the sealed post,
so the chain keeps it available and ordered next to the payment. Binding is the seven rules of T6
(`pairInstructions`, [`src/sealed.mjs`](src/sealed.mjs)): next entry, same wallet, L2 tx,
matching hash, same L1 transaction, executed-only, and a wallet↔L2 **link post** (ML-DSA-44).
Replay and front-running are covered by tests.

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

The watchtower keeps its **own** replay from posts read back from the chain, checks both roots,
builds a fraud proof, checks it locally, and only then challenges. It fills gaps the chain's batch
listing hides (rejected batches are omitted and their index is reused), keys verdicts by
`index@height`, monitors sealed coverage and stale auditor keys, and can take over batching when
posts wait (`--takeover`, T18). Solvency is a separate alarm: escrow ≥ replayed liabilities even
when no fraud proof fires ([`src/solvency.mjs`](src/solvency.mjs), T17).

<!-- #230: the one place (with "Where the watchtower runs" in docs/SUBMISSION.md) that says where the armed watcher runs; change both together. -->
**Where the watchtower runs:** the armed watchtower, `bergwacht watch --subscribe --takeover 60` (it holds the watcher key, challenges and batches), runs on our VPS as a systemd service (`deploy/vps/`), next to the keyless replay behind the dashboard; anyone can run the same replay without keys.

## Protocol surface

Workshop 4 shows the rollup lifecycle (create, batch, withdraw, receipt, one fraud). Bergwacht
keeps that lifecycle and adds the payment layer Protocol Builders actually score.

| Capability | Where it lives | Proof |
|---|---|---|
| ML-DSA-87 batch anchors + hybrid-signed txs | `bergwacht batch`; every account registers ML-DSA-87 first | 17 `MsgSubmitBatch` / `MsgExec` txs on Diana; `npm run judge` row 7 |
| Based inbox, optimistic `qledger-v1` | `bergwacht create` (RDK profile `nft`: optimistic + fraud proofs) | chain record: `settlement_mode: optimistic`, `proof_system: fraud`, `sequencing: based` |
| Sealed instructions (ML-KEM-1024 → payer, payee, auditor) | [`src/sealed.mjs`](src/sealed.mjs); keys from on-chain KEM registry | `bw pay` / `bw audit`; CBOM + `test/cbom.test.mjs` |
| Binding: atomic pair + link posts + executed-only | `pairInstructions`; [`test/binding.test.mjs`](test/binding.test.mjs) | replay / front-run cases in the suite |
| Watchtower with its own replay (both roots, local proof check) | [`src/watchtower.mjs`](src/watchtower.mjs) | three external challenges + our atomic drill on batch 8 |
| Escape hatch / takeover | `bw watch --takeover N` | batches 3, 4, 6, 7, 10, 12 on Diana (T18) |
| Solvency invariant | [`src/solvency.mjs`](src/solvency.mjs) | `bw status` / `watch`: `escrow ≥ liabilities` |
| Withdrawal (Merkle; second try refused) | `bw exit` → `bw withdraw` | ONCHAIN withdraw rows |
| Fast exit (LP hand cycle + Diana ExitVault) | `bw fastexit` / `bw lp`; `node scripts/fastexit-live.mjs` | hand cycle + vault `0x8049…6a15` (2 exits): [`evidence/ONCHAIN-fast-exits.md`](evidence/ONCHAIN-fast-exits.md) |
| Disclosure ticket (one payment, no ML-KEM secret handed over) | [`src/disclose.mjs`](src/disclose.mjs) | `bw check-ticket evidence/ticket-bergwacht-1-23.json` |
| Settlement receipt verified against the chain | `bw receipt` / `bw verify` | `evidence/receipt-bergwacht-1-batch0.json` |
| EVM settlement via `pqcVerify` | `contracts/BergwachtSettlement.sol` | `bw check-settlement bergwacht-1 0` |
| Portable proof bundle (offline re-execution + chain check) | [`src/proof-bundle.mjs`](src/proof-bundle.mjs) | `evidence/proof-bundle-bergwacht-1-batch8.json` on `web/verify.html` |
| Crypto-agility | `bw rotate auditor`; stale-key flag | ONCHAIN auditor rotation + watchtower STALE |
| Stolen-key probe | `bw qday` | classical-only txs refused; no hash to link (T12) |
| Network board (based qledger-v1 rollups whose history the node still serves; 15 of 21 in the committed snapshot) | `bw board` | `evidence/network-board.json`, `evidence/net-coverage.json` |
| Compliance: ISO 11649 RF, Travel Rule IVMS101, camt.054 | [`src/compliance.mjs`](src/compliance.mjs) | `test/compliance.test.mjs`; `evidence/camt054-bergwacht-1.xml` |
| Threat model + CBOM | [`THREAT_MODEL.md`](THREAT_MODEL.md), [`cbom.json`](cbom.json) | 20 threats; CBOM test fails on unlisted / classical KEX |
| App layer on any based rollup | `bw use <id>` | same sealing + watch path without creating a rollup |
| Dashboard (public + auditor views) | `web/index.html`, [`src/server.mjs`](src/server.mjs) | live site + `npm run dashboard` |

### What QoreChain features it uses

- **`rdk` module, optimistic `qledger-v1` rollup with based sequencing**: create, bond, deposit,
  post, `submitBatch`, `challengeBatch`, `executeWithdrawal`.
- **ML-DSA-87** on every QoreChain transaction (hybrid signing) and on every batch anchor.
- **ML-DSA-44** for L2 accounts inside the rollup.
- **ML-KEM-1024 KEM registry** (`registerKemKey`, `getKemKey`) as the public phone book, and the
  RDK's `sealEnvelope` / `openEnvelope` for the instructions.
- **Settlement receipts** (`buildSettlementReceipt`, `verifySettlementReceipt`).
- **Fraud proofs** (`buildQledgerFraudProof`, `checkQledgerFraud`) and Merkle withdrawal proofs.
- **Rollup profile `nft`.** `bergwacht create` uses the RDK preset `nft` because it is an optimistic preset with fraud proofs (the other is `custom`; `defi`, `gaming` and `enterprise` are not optimistic-with-fraud-proof presets), which is what the watchtower needs. The name is the SDK's; the chain's record for `bergwacht-1` shows `profile: nft`, `settlement_mode: optimistic`, `proof_system: fraud`, `execution_vm: qledger-v1`, `sequencing: based`. The repository records no other reason for the choice, and nothing in the NFT sense is used.

## Judge in 5 minutes

Read-only: no keys, no test QOR, nothing is sent. Node.js 22+. Times measured from a fresh clone
with an empty key directory.

```sh
git clone https://github.com/M1hairu/Switzerland_hack && cd Switzerland_hack
npm ci                        # ~5 s
npm test                      # under a minute, all offline (sealing, binding, replay, watchtower, escape hatch, CBOM, …)
export BERGWACHT_DIR=$(mktemp -d) BERGWACHT_ROLLUP=bergwacht-1
node bin/bergwacht.mjs status                                         # ~7–15 s: every batch re-executed by YOUR machine
node bin/bergwacht.mjs verify evidence/receipt-bergwacht-1-batch0.json      # ~2 s: VALID, 6 checks against the chain
node bin/bergwacht.mjs check-ticket evidence/ticket-bergwacht-1-23.json     # ~3 s: one payment disclosed, all others sealed
node bin/bergwacht.mjs check-settlement bergwacht-1 0                       # ~4 s: the EVM contract checks the anchor with pqcVerify
npm run dashboard             # http://127.0.0.1:8787 : batches, verdicts, inbox in public view
```

What to expect:

- `status`: batches 0…N of `bergwacht-1` (N = 12 on 2 Dec 2026, 20:29 UTC; it grows with every batch), each
  `✓ re-executed` by your own replay from the inbox on QoreChain, the L2 balances, and a line
  `solvency: escrow X ≥ liabilities X`. Every batch of our own rollup is listed; on a shared host
  (`bergwacht use <rollup>`) only the last 8 batches holding our posts, with a line counting the earlier ones.
  The inbox is open (based sequencing) and live drills keep running, so a later post and batch raise N
  and the amounts; `evidence/ONCHAIN.md` lists what was recorded up to its last row.
- `verify`: the settlement receipt of batch 0 checked against the chain (anchor on chain, creator's
  ML-DSA-87 key read from the chain, signature, chain id). Change one hex digit of `stateRoot` in a
  copy of the file and it says NOT VALID.
- `check-ticket`: the disclosure ticket for inbox post #23 (an RF-referenced payment): prints
  `VALID` with six ticks (post on chain, content key matches the on-chain commitment, body
  decrypts, bound to the next L2 transfer, same wallet, amount and payee), then the disclosed line
  `RF18539007547034 · ana → ben · 0.03 QOR (transfer)`, the note, and the three addresses it was
  sealed to (payer, payee, auditor). It prints no separate Travel Rule fields beyond that. No ML-KEM secret key is
  in the ticket.
- `check-settlement`: read-only `eth_call`s to BergwachtSettlement on QoreChain's EVM (chain id 9800):
  the real batch-0 anchor is accepted (ML-DSA-87 via the `pqcVerify` precompile), the same anchor
  with one bit of the root flipped reverts `BadAnchorSignature`, and the root the contract stored
  equals the chain's. A batch still in its challenge window is refused.
- [`evidence/ONCHAIN.md`](evidence/ONCHAIN.md): every transaction of the live run with explorer
  links. The stolen-key probe rows (labelled `Q-Day drill` there) have no hash on purpose: the
  chain refused the classical-only transaction, so there is no transaction to link.
- The older ticket `evidence/ticket-setoff-1-3217.json` (shared rollup `setoff-1`, ~3,200 posts) also
  checks VALID but replays that rollup's history first: ~2.5 min.

**No Node at all:** [`web/verify.html`](web/verify.html) runs the same two checks in a browser tab.
Drop a `receipt-*.json` or `ticket-*.json` (or pick one of ours, or pass `?file=`); the page reads
QoreChain's public REST endpoint from your browser (it allows CORS, so no server of ours is involved)
and shows each check VALID / NOT VALID, which reads it made, and a *flip one bit* button that changes
one hex digit of the state root or content key and re-checks: NOT VALID. A ticket reads only its two
posts by inbox sequence, so the `setoff-1` ticket takes ~1 s there. The page loads
`web/verify/verify.js`, the committed esbuild bundle of `src/verify-core.mjs` (rebuild:
`node scripts/build-web.mjs`); `test/web-verify.test.mjs` runs that bundle and the CLI on the same
recorded chain responses and requires the same per-check result. If the endpoint ever refuses a
browser, the page falls back to the dashboard's same-origin read-only proxy `/rpc/rest/…` and says
so per read; through the proxy you trust our host to forward the chain's answers unchanged.

**One batch, re-executed:** `evidence/proof-bundle-bergwacht-1-batch8.json` (and `-batch0`, which pays two
withdrawals) is a portable proof bundle for a real batch, built read-only from the testnet by
`node scripts/proof-bundle.mjs bergwacht-1 8` (#216). It carries the batch claim, every account
before the batch, the inbox posts the batch consumed and the anchor's settlement receipt, each with
its SHA-256 in a manifest. Drop it on `web/verify.html` (or pick it there). The page first checks it
with no chain read: part hashes, the root chain prevStateRoot → stateRoot → withdrawalsRoot → anchor,
the posts against the batch's `dataHash`, a re-execution of the batch, and the anchor's ML-DSA-87
signature under the key in the bundle. The anchor signs only the new state root, so the rest of
the claim is bound only by comparing it with the chain's batch record. The page then makes two reads:
`getBatch` must equal the claim and be final, and the creator's registered key must equal the
bundled one. Without the chain it says "offline checks passed, chain NOT CHECKED", never VALID.
It is re-execution, not a succinct proof.

## Proved on Diana (`bergwacht-1`)

| | |
|---|---|
| Rollup | `bergwacht-1`: optimistic, `qledger-v1`, based sequencing, 1-hour challenge window |
| Operator | `qor1mluuy0te6j5fg56p4tfg4s645jczemqn7laxrx` (stake 10,000 QOR, submitter bond 1,000 QOR) |
| Watchtower | `qor1ydnclwx5e88lsetuxfvku9ttejhxpys5h85h3x` |
| BergwachtSettlement (EVM, chain id 9800) | `0x6feb4dbd8862cf19fae74cd4c77598631e243dea` |
| Every transaction, with explorer links | [`evidence/ONCHAIN.md`](evidence/ONCHAIN.md) |

We lied to the chain four times on purpose. Each line says what it shows and what it does not:

- **Detection: three wrong roots, each rejected by a watchtower we don't run within 1–2 blocks.** We published three deliberate wrong state roots (batches 1, 2 and 5). The challengers `qor1ua2d…`, `qor1raty…` and `qor1v5np…` are watchtowers on the testnet that are not ours: none of them is one of our addresses. Each proved its batch wrong 1–2 blocks after submission, and the chain rejected it and slashed the operator bond 1,000 QOR each time ([`evidence/ONCHAIN.md`](evidence/ONCHAIN.md), rows 20:17, 20:57, 21:44). Our own replay reached the same verdict each time. That is proof, from accounts that are not ours, that every Bergwacht batch is publicly checkable and that a wrong root does not survive; our own watchtower's upheld challenge is the next line.
- **Proof: our own fraud proof upheld by the chain, once, in a drill we set up.** Racing outside watchtowers is a lottery, so for batch 8 the wrong root and our fraud proof went in **one transaction**: the operator granted the watchtower `MsgSubmitBatch` only (authz, 2 h, revoked right after), and the watchtower alone signed `[MsgExec{batch 8 with one bit of the state root flipped}, MsgChallengeBatch]`. The chain re-executed the batch inside that tx and emitted `rdk_fraud_upheld` with `challenger` = our watchtower: 1,000 QOR of operator bond slashed, 500 QOR to us, 500 burned. Then the honest batch 8 went in, anchored with ML-DSA-87. Tx [`4BEAC716…`](https://explore.qore.network/tx/4BEAC716B8C3DAF3C589EBBC52A4D582670DCC1B7655C89391706ADDE717E7DE?network=testnet), [`evidence/atomic-drill-bergwacht-1-batch8.json`](evidence/atomic-drill-bergwacht-1-batch8.json), rerun with `node scripts/atomic-drill.mjs` (simulate only without `--send`). The lie is ours, and authz is how we made sure nobody else could land in between.
- **Liveness: the watchtower batched when the operator did not.** The watchtower account submitted batch 3 by hand, then batches 4, 6 and 7 on its own from its replay (and, on 2 Dec, batches 10 and 12 from the VPS service, [`evidence/ONCHAIN.md`](evidence/ONCHAIN.md) section "Failover drill"), each after posts had waited at least 30 blocks (batch 4, `--takeover 30`) or 60 blocks (6, 7, 10 and 12, `--takeover 60`) with no operator batch (unanchored: it is not the rollup creator, THREAT_MODEL T18; [`evidence/ONCHAIN.md`](evidence/ONCHAIN.md) rows 21:38, 21:40, 22:03, 22:19). The first four are `finalized` on chain (`finalized_at` 11112359, 11112437, 11113415, 11114050). Check them yourself with `curl https://api-testnet.qore.host/qorechain/rdk/v1/batch/bergwacht-1/3` (and /4, /6, /7).
- **Every batch transaction is hybrid-signed.** All 17 transactions that submitted a batch to `bergwacht-1` as of 2 Dec 2026, 20:45 UTC (the four wrong roots, the honest ones and the watchtower's) carry a `PQCHybridSignature` extension: ML-DSA-87 next to secp256k1. `npm run judge` row 7 lists them from the chain by their `batch_submitted` event and checks each one (operator 11, watcher 6: the 11 include the wrong root of batch 8, the operator's batch submitted inside the watchtower's `MsgExec` of tx `4BEAC716…`). Count them yourself: for the operator `qor1mluuy0te6j5fg56p4tfg4s645jczemqn7laxrx` and the watcher `qor1ydnclwx5e88lsetuxfvku9ttejhxpys5h85h3x`, `curl -G https://api-testnet.qore.host/cosmos/tx/v1beta1/txs --data-urlencode "query=message.sender='<address>' AND message.action='/qorechain.rdk.v1.MsgSubmitBatch'"` returns 10 and 6 transactions, each with the extension in `body.extension_options`; the 17th is that `MsgExec`. Every Bergwacht account registers its ML-DSA-87 key before its first transaction, and the testnet runs `hybrid_signature_mode=required` (`curl https://api-testnet.qore.host/qorechain/pqc/v1/params`), which refuses a classical-only tx from such an account (THREAT_MODEL T12). "Unanchored" means a batch has no creator's multilayer anchor (so no settlement receipt of its own; a batch that keeps an already-anchored root, like batch 12, verifies through that earlier anchor), not that it is unsigned.
- **A stolen secp256k1 key moved nothing.** Our stolen-key probe (`bw qday`; labelled `Q-Day drill` in `evidence/ONCHAIN.md`, rows 19:43 and 20:09): the transfer was refused and the balance untouched; the inbox post as Ana was refused on `setoff-1`.
- **A fast exit paid before finality, and the LP got its money back.** Ana's 0.3 QOR fast exit
  (inbox post [`F805B23C…`](https://explore.qore.network/tx/F805B23C6B6932E5C960310A38392F6CCA2DD31A6AD8D476155AE75EF474574E?network=testnet),
  20:15 UTC, 1 Dec) queued withdrawal #1. The liquidity provider (the watcher account) paid Ana 0.2985 QOR
  in [`BD58462E…`](https://explore.qore.network/tx/BD58462ED8BDCB86423ED5B0C4C1E75C1C68D1D67504F6F1E541AA07E617B88D?network=testnet)
  at 20:16 (block 11106519), 9 blocks before batch 0 was even submitted (11106528) and about 2,500 blocks
  before it was final (`finalized_at` 11109000, checked on chain); the
  receipt is signed with ML-DSA-87 ([`evidence/fastexit-bergwacht-1-10.json`](evidence/fastexit-bergwacht-1-10.json)). After the window the LP
  collected the full 0.3 QOR with
  [`8EFBFE2C…`](https://explore.qore.network/tx/8EFBFE2CCCD413FFA14344EAD601BA5A827AC1E67E9BB3812D691E2E38C8C532?network=testnet)
  at 21:17: it paid 0.2985 and collected 0.3, the 0.5% fee.
- **ExitVault on Diana: two fast exits through the deployed contract.** `BergwachtExitVault` at `0x8049a4d8d44221b4f38dc20109fe723f479a6a15` (quorum of two ML-DSA-87 keys, 0.5 % fee); hashes and UTC times in [`evidence/exit-vault-live-diana.json`](evidence/exit-vault-live-diana.json), [`evidence/exit-vault-live-diana-2.json`](evidence/exit-vault-live-diana-2.json) and [`evidence/ONCHAIN-fast-exits.md`](evidence/ONCHAIN-fast-exits.md). Replay with `node scripts/fastexit-live.mjs` (`deploy | fund | request | attest | front | pay | sweep | report`). Honest scope: two exits, quorum of our own two keys (auditor and EVM settler), relayer is a script not a VPS service.
- **Fast-exit pilot, OFFLINE campaign.** `npm run fastexit-pilot:offline` runs 120 distinct withdrawals through the exit relayer and the vault mirror
  (restart after payout, duplicate inputs, a reserve/exposure circuit breaker, an empty reserve, late repayments) and reconciles the reserve to the unit:
  [`docs/fastexit-pilot-offline.md`](docs/fastexit-pilot-offline.md). Fixtures only, no transaction.
- **Bonded fast-exit pool (local EVM).** [BergwachtBondedExitVault.sol](contracts/BergwachtBondedExitVault.sol)
  reserves the entire advance in two watchers' bonds, independently of LP liquidity. Each withdrawal
  has a dedicated CREATE2 repayment address. Repayment releases the reserve. At timeout the vault
  charges the missing principal, then restores the bond if payment arrives late. See [T15](THREAT_MODEL.md#t15-fast-exit-through-a-liquidity-provider).
  This bonded pool has no published Diana deployment yet (the live vault above is `BergwachtExitVault`).

The chain's batch listing hides rejected batches, so a watchtower that only lists batches never sees
one somebody else already proved wrong. Ours fills the gaps (`allBatches` in
[`src/watchtower.mjs`](src/watchtower.mjs)), and keys verdicts by `index@height`.

## Run it

Requirements: Node.js 22+ (global WebSocket for `watch --subscribe`), test QOR (the operator needs ~12,100: rollup stake 10,000, submitter
bond 1,000, fees). Without that much, run on any existing based rollup: `bw use <rollup-id>`.

```sh
npm install
npm test                                   # offline tests: sealing, binding, replay/front-run, disclosure, compliance

alias bw="node bin/bergwacht.mjs"
bw init                                    # operator, watcher, auditor, ana, ben (keys in ~/.config/bergwacht, 0600)
bw fund 10                                 # fee money for the other accounts
bw keys                                    # auditor, watcher, ana, ben publish ML-KEM-1024 keys on chain
bw create                                  # rollup: profile nft, optimistic, qledger-v1, based; bond the submitter
bw link                                    # each wallet ↔ L2 account link (ML-DSA-44)
bw deposit ana 5 && bw deposit ben 2

bw watch                                   # second terminal: the watchtower
npm run dashboard                          # third: http://127.0.0.1:8787

bw rf INV-2026-0042                        # ISO 11649 RF reference: RF73INV20260042 (print form RF73 INV2 0260 042)
bw pay ana ben 0.75 --ref RF73INV20260042 --memo "12 wheels Gruyere AOP, net 30"
                                           # an RF ref with a wrong check digit is refused before anything is sent;
                                           # free refs (INV-2026-0042) still work; Travel Rule data sealed from profiles
bw exit ben 0.25 --ref W-0007 --memo "payroll top-up"
bw fastexit ana 0.3 && bw lp               # LP pays now, collects after the window
bw peek                                    # what the public sees
bw audit                                   # what the auditor sees, reconciled, with each payment's stage:
                                           #   posted → in batch → final → withdrawn (src/lifecycle.mjs)
bw audit --iso20022                        # + ISO 20022 camt.054 XML to evidence/camt054-<rollup>.xml (`-` = stdout)
bw batch                                   # settle on QoreChain (anchor signed with ML-DSA-87)
bw cheat                                   # a wrong root: watched, proved, rejected, bond slashed
bw history                                 # keyless: every batch (submitter, anchored or not) and every rejection (challenger, reward, delay)
bw watch --takeover 120                    # escape hatch: if posts wait 120 blocks, the watchtower bonds and batches itself
bw watch --subscribe                       # react to batch_submitted events over the node's WebSocket, not to the next poll

# after the 1-hour challenge window:
bw withdraw                                # Merkle proofs, each from the recipient's own wallet; a second try is refused
bw receipt                                 # settlement receipt, verified, saved to evidence/
bw verify evidence/receipt-*.json

# the EVM side
bw evm-setup && bw deploy                  # unified account, ML-DSA-87 key with proof of possession, contract
bw settle                                  # the contract checks the anchor with pqcVerify (a forged root reverts)
bw check-settlement bergwacht-1 0          # read-only, no key: the contract accepts the real anchor, reverts a one-bit-forged root
bw prove ben 1                             # the contract verifies "ben held ≥ 1 QOR" against the settled root

# confidentiality and drills
bw disclose <seq> --note "for the regulator" # one payment's content key, nothing else
bw check-ticket evidence/ticket-*.json     # anyone checks it against the chain
bw rotate auditor                          # new ML-KEM-1024 key on chain; old payments still open
bw pay ana ben 0.05 --ref X --stale-auditor   # the watchtower flags it STALE
bw qday                                    # a stolen secp256k1 key moves nothing

bw board                                   # re-execute every based rollup the node still serves (read-only; the committed
                                           #   evidence/network-board.json lists other teams' rollups as net-NN)
bw board --coverage --jobs 8               # dated count of independently replayed batches, no post cap (read-only, no key):
                                           #   reproduced = inbox range hash AND state root match; see evidence/net-coverage.json
bw board --only bergwacht-1 --batch 3      # reproduce one batch of that count (any rollup id, or sha256(id) for a net-NN row)
                                           #   dated counts, reasons for every unchecked range: evidence/net-coverage.md
                                           #   limit: a rollup whose early inbox accumulator the node has pruned stays unchecked
                                           #   (net-16: all posts downloaded, no range authenticable from genesis; see the run note)
bw evidence                                # evidence/ONCHAIN.md from the event log
```

Keep the same `BERGWACHT_DIR` when you restart `bw watch`. It loads
`replay-<rollup>.json` and re-checks batches after the saved final batch.
Watch alerts go to the terminal or service journal and to `events.jsonl`
in that directory. The event kinds are `batch-delay`, `fraud-detected`
and `solvency-breach`. The delay limit is 120 blocks by default.
Set `--takeover <blocks>` to change that limit and enable takeover.

Run a second watchtower from a separate cache directory to monitor batch roots and solvency without
wallet keys. Add `--once` for a single poll that exits with status 1 if batch replay fails or finds a
root mismatch in a batch still on chain.

```bash
BERGWACHT_DIR="$HOME/.config/bergwacht-observer" BERGWACHT_ROLLUP=bergwacht-1 \
  node bin/bergwacht.mjs watch --observe --subscribe
```

Every poll of `watch` (armed or `--observe`) appends a `poll` record to `events.jsonl`; `bw uptime [events.jsonl]` turns them into
availability: healthy time, stale replay (chain head moved, ours did not) vs a quiet inbox, RPC outage, down time, longest gap and
time to recover ([`src/uptime.mjs`](src/uptime.mjs)). So far only a short measurement exists ([`evidence/uptime-2026-12-02.txt`](evidence/uptime-2026-12-02.txt));
the 24 h and 7 d soaks are not done (runbook: [`deploy/vps/README.md`](deploy/vps/README.md)).

Detection quality is measured two ways, kept apart: `node scripts/detect-bench.mjs` runs labelled
**fixtures** (matching roots, state-root mismatch, withdrawals-root mismatch, unavailable inbox data)
through the observer and counts misses, false alarms and indeterminate outcomes separately
(unavailable data is indeterminate, never a match); live latency from real batches is in
`evidence/detect-latency-2026-12-02.md`.

With `--subscribe`, the observer also runs a read-only fast path (`src/stream-observer.mjs`): on a
batch event it fetches only that batch, checks the entries it consumed against the chain's inbox
accumulator, replays them from a verified checkpoint and compares the state and withdrawals roots,
printing `stream: batch N ... match (X ms, K RPC calls)`. A dropped or duplicate entry or event, a
skipped block or batch index, a reused index or a restart makes it fall back to the canonical
replay, which stays authoritative; data it cannot verify is reported as indeterminate, never as a
match or mismatch. Entries are still read with a transaction search per event (not pushed over the
WebSocket), and the before/after p50/p95 comes from #295.

The network board scans three rollups concurrently by default. Set `bw board --jobs 1` for serial
requests or choose up to eight workers.

A complete fast-exit cycle by hand is already on chain (`bw fastexit` + `bw lp`, `bergwacht-1`):
ana's 0.3 QOR withdrawal [F805B23C6B…](https://explore.qore.network/tx/F805B23C6B6932E5C960310A38392F6CCA2DD31A6AD8D476155AE75EF474574E?network=testnet)
→ the LP pays 0.2985 QOR before the batch is final [BD58462ED8…](https://explore.qore.network/tx/BD58462ED8BDCB86423ED5B0C4C1E75C1C68D1D67504F6F1E541AA07E617B88D?network=testnet)
→ after finality the LP executes the withdrawal and is repaid 0.3 QOR (advance plus the 0.0015 QOR fee)
[8EFBFE2CCC…](https://explore.qore.network/tx/8EFBFE2CCCD413FFA14344EAD601BA5A827AC1E67E9BB3812D691E2E38C8C532?network=testnet)
([`evidence/ONCHAIN-fast-exits.md`](evidence/ONCHAIN-fast-exits.md)). The vault below automates the same cycle.

`BergwachtExitVault` is deployed on Diana (`0x8049a4d8d44221b4f38dc20109fe723f479a6a15`, quorum of two
ML-DSA-87 keys, 0.5 % fee) and two fast exits ran on it (the second driven by the unattended loop `run`), with hashes and UTC times in
`evidence/exit-vault-live-diana.json`, `evidence/exit-vault-live-diana-2.json` and `evidence/ONCHAIN-fast-exits.md`: `node scripts/fastexit-live.mjs
deploy | fund | request | attest | front | pay | sweep | report` (not in `bergwacht`'s own CLI; the
relayer step is `src/exit-live.mjs`, tested offline against a fake chain in `test/exit-live.test.mjs`).
Honest scope: two exits, a quorum made of our own two keys (auditor and EVM settler), the relayer is a script (not a VPS service).
`src/scenario-cycle.mjs` runs the whole instant-exit cycle **offline, on fixtures** (no chain, no
keys; `node --test test/scenario-cycle.test.mjs`): a sealed L2 withdrawal to the vault's exit
address → a data receipt showing the ciphertext and its L2 payment in one batch (inclusion only, no
plaintext, no key) → two watchtowers replay the batch and sign → a relayer fronts it before
finality → after finality one sweep repays the vault. A second relayer pass is refused
(`AlreadyFronted`); with one signature or an empty reserve nothing is fronted and the exit address
pays the user in full after finality. The vault there is `ExitVaultMirror`, a JS mirror of the
contract's checks, not the deployed contract.

`bw demo` runs pay → exit → peek → audit → batch → status in one go.

### Compliance payloads

What a bank or a VASP needs next to a payment, carried in the sealed instruction
([`src/compliance.mjs`](src/compliance.mjs), pure functions; tests in `test/compliance.test.mjs`):

- **ISO 11649 RF creditor reference** — the structured reference of the Swiss QR-bill (`SCOR`):
  `RF` + 2 check digits (02–98; the aliases 00, 01, 99 are refused) + up to 21 letters/digits,
  ISO 7064 mod 97. Any `--ref` that starts with
  `RF` and two digits must pass the check (spaces and lower case are normalised to the electronic
  form); otherwise the payment is refused before a key is read. Other references stay free text,
  up to 35 bytes (ISO 20022 `EndToEndId` is Max35Text). `bw rf <invoice>` makes one.
- **FATF Travel Rule (R.16, EU TFR) in IVMS101 shape** — originator and beneficiary: a natural
  person (family and given name, country of residence) or a legal person (legal name, LEI checked
  with ISO 17442 mod 97, country of registration), plus the wallet address. The payer's client
  takes the names from per-role profiles: `config/travel-rule-profiles.json` (fictional: "Ana Alpenrose", "Ben's
  Fromagerie GmbH" with a made-up LEI `BERGWACHTDEMO0000019`), overridden by
  `~/.config/bergwacht/profiles.json`. Sealed as a compact record (`{f,g,c,a}` / `{n,l,c,a}`)
  that `toIvms101` expands to IVMS101 `originator.originatorPersons[]` /
  `beneficiary.beneficiaryPersons[]` + `accountNumber[]` and back without loss. The checks above
  run on the sender's side; `bw audit` runs them again on every opened record (the payer's client
  may not be ours), prints `TR INVALID: …` for a record that fails, flags one whose originator
  wallet is not the wallet that signed the post, and replaces control characters in any sealed
  text before printing it.
- **Invoice reconciliation** — `bw audit --invoice RF73INV20260042 ben 0.75` checks one invoice
  on the selected rollup using the auditor's keys. Supply a valid RF, the recipient (`ana`,
  `ben`, or a 64-digit hex L2 account ID), and the invoice total in QOR. The command replays
  the full inbox and matches the normalized RF and the actual L2 recipient. Each distinct
  executed transfer from another account can pay an installment, even when two installments
  have the same amount.
  A repost of the same signed L2 transaction is shown as a duplicate when the original matches
  the invoice. The repost adds zero. The report shows the final total, pending total and balance
  due in integer uQOR. The invoice closes when transfers in their own final covering batches
  meet the total. Any excess is shown as overpaid.
- **ISO 20022 camt.054** — `bw audit --iso20022` writes the reconciled payments as a
  `BkToCstmrDbtCdtNtfctn` (camt.054.001.08 element names), one `Ntfctn` per user account: `Ntry`
  with `Amt Ccy="QOR"`, `CdtDbtInd` from that account's side, `Sts` BOOK (final) or PDNG,
  `Refs/EndToEndId` = the ref, `RmtInf/Strd/CdtrRefInf` (SCOR) for a valid RF ref, else
  `RmtInf/Ustrd`, `RltdPties` with names and wallet addresses. Names in the XML come **only from
  the sealed Travel Rule record** and only when it passes re-validation; a payment without one
  (older posts, exits, fast exits) gets `<Nm>NOTPROVIDED</Nm>`, never a name from the auditor's
  local profiles. `--iso20022` takes `-` (stdout) or a path ending in `.xml`; anything else after
  it stays the inbox range (`audit --iso20022 0 22`). All user text is XML-escaped; characters XML 1.0 cannot carry become U+FFFD. Sample from the live rollup:
  [`evidence/camt054-bergwacht-1.xml`](evidence/camt054-bergwacht-1.xml).

**Size.** Three ML-KEM-1024 ciphertexts already take ~5.4 KB of the 6 KiB a qledger-v1 post may
have (`QLEDGER_MAX_POST_BYTES` = 6144; the chain's own per-message limit is 128 KiB, so 6 KiB is the
one that binds). Every text limit is therefore counted in sealed (JSON-escaped) bytes: memo 280,
ref 35, each natural-person name part 35, legal name 50, wallet address 64. The worst case —
3 recipients, every limit reached, u64 amount and nonce — seals to **6,122 of 6,144 bytes**
(tested).

## Layout

```
bin/bergwacht.mjs     CLI: every command above
src/sealed.mjs        sealed instructions: seal, parse, open, pair with their L2 tx
src/watchtower.mjs    independent re-execution and fraud proofs
src/solvency.mjs      escrow ≥ balances + unpaid withdrawals
src/inbox.mjs         reading the based inbox back from QoreChain
src/lib.mjs           accounts, hybrid-signing RDK clients, state, event log
src/wallet.mjs        multi-message hybrid transactions (the atomic pair), bank sends
src/subscribe.mjs     batch_submitted events over the CometBFT WebSocket
src/escape.mjs        escape hatch: when the watchtower takes over batching
src/lifecycle.mjs     payment stages: posted → in batch → final → withdrawn
src/replay.mjs        entry-by-entry qledger-v1 replay, wallet ↔ L2 link posts
src/disclose.mjs      disclosure tickets: make and check against the chain
src/inbox-read.mjs    inbox posts out of chain txs + the accumulator check (CLI and browser share it)
src/verify-core.mjs   browser verifier: receipt and ticket checks, read routing (bundled to web/verify/)
src/proof-bundle.mjs  batch proof bundle: build, and verify offline (manifest, root chain, re-execution)
src/compliance.mjs    RF reference (ISO 11649), Travel Rule (IVMS101), camt.054 XML (ISO 20022)
config/               fictional Travel Rule profiles for ana and ben
src/evm.mjs           EVM side: unified account, PQC key registration, scoped EVM windows
contracts/            BergwachtSettlement.sol (pqcVerify, pqcKeyStatus, SHA-256 state witness)
media/                cover, demo-video builder (scenes from real command output)
src/server.mjs        dashboard API (127.0.0.1 only); public mode: no auditor view, read-only /rpc proxy
deploy/vps/           the live site: systemd units (dashboard, armed watchtower), update and board timers, Caddy snippet
web/index.html        dashboard: batches, watchtower log, inbox in public and auditor view
web/verify.html       verify a receipt, ticket or batch proof bundle in the browser; web/verify/verify.js is its bundle
scripts/build-web.mjs builds web/verify/verify.js (esbuild, dev only)
scripts/proof-bundle.mjs bundles one real batch into evidence/ (read-only chain reads)
test/                 node:test suite (offline)
evidence/             settlement receipts and batch proof bundles anyone can verify
THREAT_MODEL.md       assets, actors, 20 threats, residual risks
```

## Honest limits

- Amounts and the L2 transaction graph are public by design; that is what makes fraud proofs
  possible. Hiding them needs zk settlement (QoreChain's `encapsulated` mode).
- A payment without a sealed instruction is *reported* by the watchtower, not *rejected* by the
  chain: `qledger-v1` cannot see instructions.
- Sealed posts must fit the inbox's 6 KiB limit: 3 recipients, a memo up to 280 sealed bytes, and
  Travel Rule names up to 35 (natural) / 50 (legal) bytes.
- The camt.054 export uses ISO 20022 element names but is not a bank file: `QOR` is not an ISO 4217
  currency, amounts carry up to 6 decimals (the schema allows 5), and the L2 tx hash (64 hex) goes
  in `AddtlTxInf` because no Max35Text reference fits it. It has not been validated against the
  official XSD.
- Travel Rule data is what the payer's profile says; nothing verifies the identity behind it
  (no VASP-to-VASP protocol such as TRISA/TRP, no KYC).
- The record has IVMS101 shape but is not a complete IVMS101 Travel Rule dataset. One recipient
  can carry a natural-person geographic address (street, post code, town, country) or a date and
  place of birth, plus the existing name fields; countries are ISO 3166-1 alpha-2. `fit` in
  `src/ivms-full.mjs` computes a lower bound of the signed post: compact JSON, the 2420-byte
  ML-DSA-44 payer signature, one ML-KEM-1024 ciphertext (1568 bytes), the envelope overhead and
  the post header (memo, ref and the fields `sealInstruction` adds are not counted; the real post
  is 200–300 bytes larger in the tests). It accepts only exactly one recipient, under
  `QLEDGER_MAX_POST_BYTES` (6144); any other recipient count is refused outright, not measured.
  Both identifiers are accepted only when the same lower bound still fits. A national ID or customer ID is still absent, and a
  legal person may have no LEI.

## Upstream

Replaying our own batches against the RDK turned up a gap in it: on finalized batches 0 and 1 of
`bergwacht-1`, `executeQledger` reproduces the chain's state and withdrawals roots, while the
generic `transitionRootValidator` returns `false` and `fraudProofForBatch` builds a proof against
the honest batch. The RDK's own settlement docs limit that rule to rollups created before v3.2.8;
its watchtower guide does not. Reported as
[qorechain/qorechain-rdk#6](https://github.com/qorechain/qorechain-rdk/issues/6) with a public
fixture and a regression test (draft and test: [`docs/upstream/qledger-generic-validator/`](docs/upstream/qledger-generic-validator/);
our pin of today's behaviour: `test/rdk-qledger-conformance.test.mjs`). Bergwacht itself checks
batches with `executeQledger` only.

## Credits

- The rollup lifecycle follows QoreChain's Workshop 4 example
  ([qorechain/build-before-qday](https://github.com/qorechain/build-before-qday), Apache-2.0).
- [`@qorechain/rdk`](https://www.npmjs.com/package/@qorechain/rdk) and
  [`@qorechain/sdk`](https://www.npmjs.com/package/@qorechain/sdk) (Apache-2.0), which use
  [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum) and
  [`@noble/ciphers`](https://github.com/paulmillr/noble-ciphers) (MIT).
- `web/waves.js` is a dependency-free WebGL port of the `silk` preset of React Bits PatternWaves (David Haz, MIT + Commons Clause; [`web/LICENSE-react-bits.md`](web/LICENSE-react-bits.md)).
- Built with AI assistance: see [`AI_USAGE.md`](AI_USAGE.md).

## License

Apache-2.0. See [`LICENSE`](LICENSE).
