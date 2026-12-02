# Bergwacht threat model

Bergwacht is an optimistic payment rollup on QoreChain (`qledger-v1` execution, based sequencing).
Amounts and accounts settle in public so anyone can re-execute the rollup. The commercial
details of each payment (invoice reference, memo, bank details) are sealed with ML-KEM-1024 to the
payer, the payee and an auditor. A watchtower re-executes every batch and proves fraud on chain.

This document lists what we protect, against whom, how, and what we do **not** protect.

## Assets

| Asset | Where it lives |
|---|---|
| Users' L2 balances | the rollup state, committed by each batch's state root |
| Funds in the rollup escrow on QoreChain | the `rdk` module, paid out only against a final batch's withdrawals root |
| The operator's stake (10,000 QOR) and submitter bond (1,000 QOR) | the `rdk` module |
| Payment instructions (ref, memo, Travel Rule originator/beneficiary: names, country, LEI, wallet addresses) | sealed posts in the rollup inbox |
| Settlement receipts | JSON files handed to third parties (exchanges, auditors, other chains) |
| Keys | `~/.config/bergwacht/*.json`, mode 0600, testnet only |

## Actors

- **Operator / sequencer**: submits batches. Can lie about the state root.
- **Users** (Ana, Ben): sign L2 transactions with ML-DSA-44 and post them from their own QoreChain
  wallet, hybrid-signed (secp256k1 + ML-DSA-87).
- **Auditor**: may read every instruction. Holds an ML-KEM-1024 key registered on chain.
- **Watchtower**: anyone. Ours runs as a separate account from the operator.
- **Public / chain observer**: reads every block, mempool included.
- **Quantum adversary ("Q-Day")**: can break secp256k1, X25519 and RSA, can harvest ciphertext
  today and decrypt it later. Cannot break ML-DSA or ML-KEM.

## Threats and mitigations

### T1. Operator publishes a wrong state root (steals or freezes funds)

- **Mitigation:** optimistic settlement with a 1-hour challenge window. The watchtower
  (`bergwacht watch`, `src/watchtower.mjs`) keeps its own copy of the state, built only from posts
  read back from QoreChain and checked against the chain's inbox accumulator. For every batch it
  re-executes the consumed range with `executeQledger` and compares both the state root and the
  withdrawals root (`withdrawalsRootMatches`). On a mismatch it builds a fraud proof
  (`buildQledgerFraudProof`), checks it locally (`checkQledgerFraud`) and only then sends
  `challengeBatch`; the chain re-executes the batch itself, rejects it and slashes the submitter
  bond: half burned, half to the challenger. (The RDK's generic `transitionRootValidator` flags
  honest qledger-v1 batches on the testnet, so we do not use it.) A batch is marked checked only
  after the check succeeded; a fraudulent batch is never applied, so later batches are judged on
  the honest state. The live watch logs which roots mismatch for each newly detected fraud.
  On restart it resumes from its saved final batch and re-checks batches after that checkpoint.
- **Demo:** `bergwacht cheat` flips one bit of an honest root; `bergwacht watch` catches it.
- **Live result:** we published three wrong roots on `bergwacht-1` (batches 1, 2 and 5). Three
  testnet watchtowers not run by us proved them wrong one or two blocks later (txs
  `3F0EBF0B…`, `A07740C7…`, `198EA429…` in `evidence/ONCHAIN.md`); the chain rejected each,
  rolled the inbox back and slashed 1,000 QOR of bond each time. Our watchtower reached the same
  verdict with a locally checked proof; with `watch --subscribe` the event for batch 5 arrived in
  its own block, and the chain had rejected it in the next one before our challenge went out.
- **Our own challenge, upheld (#217):** for batch 8 the lie and our proof travel in one tx, so no
  one can land in between: the operator grants the watchtower `MsgSubmitBatch` only (authz, 2 h,
  revoked right after) and the watchtower alone signs `[MsgExec{wrong-root batch 8},
  MsgChallengeBatch]`. `rdk_fraud_upheld` names our watchtower as challenger (tx `4BEAC716…`,
  `evidence/atomic-drill-bergwacht-1-batch8.json`). Two signers were tried first and do not work
  on Diana: a tx carries at most one PQC extension, and every PQC-registered signer must match it
  (see T12). This proves the proof path end to end; it says nothing about winning a race.
- **Rejected batches are not listed** by the chain's batch query, and a rejected batch's index is
  reused by the next submission. The watchtower fills listing gaps with direct queries and keys
  verdicts by `index@submission height`, so neither hides a batch from it.
- **Residual:** safety needs at least one honest, live watchtower within the window. The testnet
  already runs several, and anyone can run ours.

- **Streaming observer (read-only, `watch --observe --subscribe`, #296):** a faster verdict path that
  never replaces the canonical replay. It emits a match or mismatch only for an inbox range that
  passed the chain's accumulator check, replayed from a checkpoint the canonical replay (or its own
  earlier verified match) produced; a dropped/duplicate entry or event, skipped block, reused batch
  index or restart falls back to canonical replay, and unverifiable data is "indeterminate". It holds
  no key and sends no transaction.

### T2. Operator reorders, censors or invents transactions

- **Mitigation:** based sequencing. Users post directly to the rollup inbox on QoreChain; the
  inbox order is the transaction order and every batch must consume a contiguous range whose
  accumulator the chain checks (`data_hash`). The operator cannot drop or reorder a post, and an
  L2 transaction needs the sender's ML-DSA-44 signature, so the operator cannot forge one.

### T3. A withdrawal is paid twice or paid without being in the state

- **Mitigation:** the chain pays only with a Merkle proof against a **final** batch's withdrawals
  root, and marks each withdrawal index as spent. `bergwacht withdraw` shows the second attempt
  refused.

### T4. A forged settlement receipt

- **Mitigation:** `verifySettlementReceipt` re-reads everything from QoreChain and trusts nothing
  in the file: rollup-to-layer binding, batch state root, anchor on chain, creator key read from
  chain, ML-DSA-87 signature over the anchor, chain id. `bergwacht receipt` shows that changing one
  hex digit makes it invalid. Receipts committed in `evidence/` can be checked by anyone with
  `bergwacht verify`.
- **In a browser** (`web/verify.html`, #150): the same `verifySettlementReceipt`, bundled, reads
  the public REST endpoint directly from the judge's browser. If the browser is refused and the
  page falls back to the dashboard's same-origin proxy, it says so per read: through the proxy the
  answers are only as honest as our host, which could serve a consistent fake chain. Direct reads
  (the default; the testnet endpoint allows CORS) do not depend on us.
- **A batch proof bundle** (`src/proof-bundle.mjs`, #216): one JSON file with four parts (batch
  claim, pre-state accounts, the inbox posts the batch consumed, the anchor's settlement receipt
  plus the creator's ML-DSA-87 key) and a SHA-256 manifest of them. Verify, offline in Node or in
  `web/verify.html`, refuses a bundle when a part's hash or size differs from the manifest, when the
  pre-state does not hash to `prevStateRoot`, when header, claim and anchor disagree on rollup,
  batch, roots or anchor, when the posts are not the batch's range or do not hash to its
  `dataHash`, when re-executing them (`replayDetailed`, the watchtower's code) does not give the
  claimed state and withdrawals roots, or when the anchor signature does not verify under the
  bundled key. The anchor signs only the new state root. Nothing signed binds `prevStateRoot`,
  the inbox range, `dataHash` or `withdrawalsRoot`. With the genuine receipt and key, a
  self-consistent bundle can rewrite the batch's history: pre-state set to the real post-state,
  zero posts, `prevStateRoot = stateRoot`, no withdrawals. That bundle passes every offline check
  (pinned in `test/proof-bundle.test.mjs` for the real batches 0 and 8), and verifying the bundled
  receipt on its own passes as well, because the receipt is genuine. So the claim is bound only by
  comparing it with the chain's batch record, and the key only by comparing it with the creator's
  registered key. `src/verify-core.mjs` makes these two read-only reads after the offline checks
  (`getBatch` must equal prevStateRoot, stateRoot, withdrawalsRoot, dataHash and the inbox range,
  with status final; `getRollup` → `getPqcAccount` must equal the bundled key). If the chain cannot
  be read, the result is "offline checks passed, chain NOT CHECKED", not VALID.
  **Residual:** the comparison is only as honest as the node that answers it (see the endpoint
  warnings above). A batch whose record the chain has pruned (404, but the chain still anchors
  its state root at that height) is shown as chain claim NOT CHECKED, never VALID; a 404 with no
  such anchor is refused. Offline, batch 0 must start from genesis (empty-ledger `prevStateRoot`,
  inbox start 0), so the empty-history forgery of batch 0 fails even after its record is pruned.
  A rewritten manifest is caught only by the later checks, not by the hashes
  themselves; the manifest is not signed. The bundle is plain re-execution: the verifier redoes
  the batch's work, there is no succinct or zero-knowledge proof.

### T5. Harvest-now-decrypt-later on payment details

- **Mitigation:** instructions are sealed with ML-KEM-1024 (FIPS 203) to keys published in
  QoreChain's KEM registry (the RDK's `sealEnvelope`). A fresh 32-byte content key encrypts the
  body with AES-256-GCM, with the whole envelope header (recipients, fingerprints, KEM
  ciphertexts, key commitment) as associated data. For each recipient the content key is wrapped
  under a key derived from that recipient's ML-KEM-1024 shared secret together with
  `(chain id, rollup id, epoch, member)`. No classical key exchange is involved, so a quantum
  adversary has nothing to break; AES-256 keeps ~128-bit security against Grover.
- **Residual:** amounts, L2 account ids, timing and the number of recipients are public by design:
  they are what makes fraud proofs possible. The envelope header also lists each recipient's
  QoreChain address and key fingerprint in clear (that is how a recipient finds its entry), so an
  observer learns *which wallets* can read a payment, and the link posts tie wallets to L2
  accounts. Bergwacht hides the *content* of the instruction (invoice, memo, bank details, names
  behind the wallets), not *who pays whom how much*. Full amount privacy needs a zk rollup
  (QoreChain's `encapsulated` privacy mode), which is out of scope for this build.

### T6. Someone attaches a false instruction to another user's payment

Example: Mallory posts an instruction saying Ana's payment to Ben was for "INV-FAKE".

- **Mitigation, seven rules** (`pairInstructions` in `src/sealed.mjs`, checked in this order; each
  has a unit test in `test/binding.test.mjs` asserting its refusal reason). An instruction
  binds to a payment only when:
  1. there is an entry after it ("no entry after it");
  2. that next entry has the same poster (wallet) as the instruction;
  3. that next entry is an L2 transaction;
  4. that L2 transaction's SHA-256 is the one the instruction names;
  5. both entries are in the same L1 transaction (checked when both carry an L1 tx hash). The payer
     sends them as two messages of ONE hybrid-signed QoreChain transaction, so they land atomically
     at consecutive sequences. Rules 2 and 5 are separate checks: the same wallet could post the two
     in different L1 transactions, and that is refused;
  6. that L2 transaction actually executed in our replay, so a re-posted copy never binds;
  7. the wallet is the one **linked** to the payer's L2 account: once, each user posts a link (an
     ML-DSA-44 signature by the L2 key over the wallet address, chain id and rollup id). Only the
     L2 key holder can make it, and a copied link fails because the wallet address is signed.
  Rules 6 and 7 need the replay result and link posts; without them (offline) the pair carries
  `ownerChecked: false`.
- **Replay:** Mallory re-posts Ana's already-paid transaction later with her own instruction. The
  copy does not execute (nonce used), so it binds to nothing and is not counted as a payment.
  Invoice reconciliation reports the duplicate when it can match the L2 hash to a known
  payment for that RF and recipient. It credits verified transfers from another account that executed in the
  full replay and whose L2 inbox entries are covered by final batches. A posted transfer or one
  in an open challenge window remains pending.
- **Front-running:** Mallory copies Ana's L2 transaction from the mempool and lands it first with
  her own instruction. Her pair fails rule 7; Ana's later pair fails rule 6. The money moves exactly
  as Ana signed, nobody's annotation is accepted, and the watchtower reports a payment with no valid
  instruction. Ana re-posts her instruction for the record.
- **The BWSI version byte is not AEAD-bound.** Rewriting a v2 post as v1 yields a plaintext that
  does not parse (the 2420-byte signature comes first), so the post fails to open (`not valid JSON`;
  version byte written by `sealInstruction`, plaintext split in `splitPlaintext` (both `src/sealed.mjs`),
  surfaced as `openError` in `inboxRows` in `src/server.mjs`). A v1 post is only as authentic as its pairing
  (same linked wallet, executed tx), and only the payer can produce that.
- **Before this design:** an earlier version checked only rules 1–4; a reviewer showed that a
  replayed copy let anyone attach an annotation. That is fixed and covered by tests.

### T7. Payment without an instruction (compliance gap)

- **Mitigation:** the watchtower checks coverage for every batch without decrypting anything:
  every L2 transaction should have a bound sealed instruction, and every instruction should list
  the auditor's on-chain key fingerprint among its recipients. Gaps are logged and shown on the
  dashboard. The rollup does not *reject* such payments (the chain's `qledger-v1` rule cannot see
  them); this is a monitoring control, stated honestly.

### T8. Key substitution (sealing to an attacker's ML-KEM key)

- **Mitigation:** recipients' ML-KEM-1024 keys are read from QoreChain's KEM registry, written
  by a transaction hybrid-signed by the owner's account. The envelope records each recipient's key
  fingerprint, and `bergwacht keys` checks the on-chain key against the local one.
- **Rotation drill** (`bergwacht rotate auditor`): the auditor registers a new ML-KEM-1024 key on
  chain; payers read the registry, so new instructions go to the new key; the old key is archived
  so old instructions stay readable; the watchtower flags any payment sealed to the retired key
  after the rotation block as STALE.
- **Residual:** a compromised wallet can also rotate its KEM key; later instructions then go to
  the attacker's key. The watchtower shows every rotation, but cannot tell an honest rotation from
  a malicious one.
- **Residual (STALE check):** `status` in `src/kem-history.mjs` reads the rotation list the
  watchtower recorded (`{ fingerprint, fromHeight }`). `keyAt(height)` is the last rotation with
  `fromHeight <= height`. A post is `current` when its fingerprint is that key, `stale` when the
  fingerprint is an older rotation — including a post between two rotations sealed to the key the
  earlier rotation already retired — and `unknown` when the fingerprint matches nothing in the
  list. The chain's KEM registry still has no history by height, so the rotation list is only as
  good as what the watchtower recorded. The CLI coverage line (`bin/bergwacht.mjs`, `stale`
  filter) does not call `status` yet and still misses the between-rotations case;
  `state.rotations` would need mapping to `{ fingerprint, fromHeight }`.

### T9. Data availability of instructions

- **Mitigation:** sealed posts are in the inbox, so the batch's `data_hash` commits to them and
  the bytes are in QoreChain block history. The chain keeps commitments; nodes prune bytes after
  the retention window, so the auditor should archive what it decrypts.

### T10. Operator key compromise

- **Impact:** an attacker can submit batches, but every wrong root is still provable fraud (T1),
  and it cannot sign users' L2 transactions (T2). It can stop submitting batches (liveness).
- **Mitigation:** hybrid signing on every QoreChain transaction (secp256k1 + ML-DSA-87); anchors
  signed with ML-DSA-87; testnet-only keys in 0600 files, never printed or committed.

### T11. Replay across rollups or chains

- **Mitigation:** L2 transactions are signed over chain id and rollup id; envelopes are bound to
  `(chain id, rollup id)` (a test shows the same post does not open under another rollup id);
  receipts carry and check the chain id.

### T12. Q-Day: the classical keys are broken

- **Stolen-key probe** (`bergwacht qday`, run on the testnet): Mallory holds Ana's secp256k1 private key.
  A classical-only transfer from Ana's wallet is refused by the chain ("has a registered PQC key
  and must include the hybrid signature extension"), and no fee is taken. Inside the rollup, L2
  accounts are ML-DSA-44 only, so the classical key cannot sign for them. Sealed instructions use
  ML-KEM-1024 only.
- **Co-signer probe** (`scripts/cosigner-probe.mjs`, `evidence/cosigner-probe.json`, #217): could
  Mallory make Ana a *second* signer of her own hybrid tx, signing for Ana with the stolen
  secp256k1 key only? The chain refuses with code 21 ("PQC signature verification failed for
  qor16tgt…"), and Ana's balance is untouched: the hybrid check applies to every PQC-registered
  signer, not only the first. A tx with two PQC extensions is refused as malformed.
- **Residual:** an account that never registered a PQC key is still classical-only until it does;
  `src/wallet.mjs` registers the ML-DSA-87 key (with proof of possession) before the first
  transaction of every Bergwacht account.

### T13. Disclosure to a third party

- **Mitigation:** a disclosure ticket (`bergwacht disclose <seq>`) carries only the 32-byte content
  key of one envelope. Anyone checks it against the post on chain (`check-ticket`): the key must
  match the envelope's on-chain commitment, the body must decrypt (AES-256-GCM, header as
  associated data), and it must bind to the next L2 transaction. Other payments use other content
  keys; no ML-KEM secret key is handed over. `web/verify.html` runs the same `checkTicket` in a
  browser; the two posts it reads are checked against the chain's inbox accumulator exactly as the
  CLI does (`src/inbox-read.mjs`, shared), so a node that serves a changed post is caught.
- **Residual:** whoever holds a ticket can read that one payment. A client can check a revocation list (`src/ticket-revoke.mjs`); `check-ticket` does not consult one yet.

### T14. Running on a shared host rollup

- Bergwacht can run on any based qledger-v1 rollup (`bergwacht use <id>`): anyone may post,
  deposit, withdraw and challenge there. The host's operator then sequences and anchors our
  batches. Our watchtower still re-executes every host batch from its own replay, so a wrong root
  is provable no matter who submitted it; the host can delay settlement (liveness) but not steal.

### T15. Fast exit through a liquidity provider

- **How it works:** the user withdraws on L2 to the LP's address, with a sealed instruction naming
  the user's QoreChain address and the fee. The LP pays at once on QoreChain, checking first with
  its own replay that the L2 withdrawal executed and is bound to the instruction (rules of T6), and
  signs an ML-DSA-87 receipt over the payout. It collects the withdrawal after the window.
- **Risk to the LP:** if the batch carrying the withdrawal is proved wrong, the withdrawal is
  re-executed in the next honest batch from the same inbox post, so it still exists; the LP only
  waits longer. The LP pays only for withdrawals its replay executed, never on the operator's word.
- **Risk to the user:** none beyond waiting: if the LP does not pay, the withdrawal still goes to
  the LP's address and the user has a sealed, on-chain record of the agreed payout to claim.
- **Residual:** the LP's liquidity and honesty about paying; the fee is visible to the auditor.
- **Vault variant (deployed on Diana, #215, #261):** `BergwachtExitVault`
  (`0x8049a4d8d44221b4f38dc20109fe723f479a6a15`, quorum 2 of 2) fronts an exit signed by a quorum
  of watchtowers (ML-DSA-87), each of which replays the batch and signs only a withdrawal that
  executed under the root it reproduces. A data receipt proves inclusion (the sealed post and its
  L2 payment in one batch), not execution: a payment that failed on replay is included and never
  fronted. A repeat front is refused (`AlreadyFronted`); a front refused for lack of reserve is not
  recorded. Without the quorum or the reserve the user still gets the full amount from the exit
  address after finality. Shown live (`evidence/exit-vault-live-diana*.json`): the vault paid
  before the batch was final, the withdrawal was executed to the CREATE2 exit address after
  finality, one `sweep` repaid the vault, and a restarted relayer and sweeper sent nothing.
- **What the live run does not show:** (1) the two quorum keys are both ours (auditor and the EVM
  settler), not independent third parties; the VPS watchtower's own key was not in the quorum.
  The vault is as honest as that quorum: if a quorum signs a root that is later proved wrong, the
  vault has already paid and loses the advance (the LP's risk above, now the vault's); the
  mitigation is that members sign only a root their own replay reproduces. (2) The relayer is a
  script (`scripts/fastexit-live.mjs run`), not a service on the VPS. (3) One exit per run; the
  reserve was 1 QOR. (4) The vault trusts `pqcKeyStatus` for member keys: a member who rotates or
  loses its key makes `front` revert `KeyNotUsable` until the quorum is redeployed (no owner by
  design).

- **Bonded vault variant (#280, local EVM):** Deploy the matching `contracts/out` vault artifact.
  Fund LP liquidity by sending QOR to the vault. Each of the two watchers funds its own bond with
  `depositBond`. Choose a fresh request ID and compute the dedicated repayment address with
  `bondedExitRoute` in `src/bonded-exit.mjs`. Check it against the deployed vault's
  `repaymentAddress`, then use its `qor1` encoding as the L2 withdrawal recipient. Each watcher
  independently replays the canonical Diana inbox from
  its own verified checkpoint and uses `attestBondedExit` to sign only the matching executed
  withdrawal. Submit the signatures in constructor watcher order to `front`. The current registered
  public keys must differ. An advance reserves
  its full net payout, split between the watchers. The LP cannot spend their reserve. The
  non-advanced withdrawal still pays the user in full through `sweep` after chain execution.
- **Covered amount:** The advance carries principal risk until its unique repayment address receives
  funds. Anyone can call `sweep` after full payment or after the configured repayment window expires.
  Missing principal comes out of the signed watchers' bonds. A delayed reimbursement first restores
  the charged bonds. Full coverage applies to the advance, excluding the fee. The role accounts and the
  user payout address must accept native QOR.
- **Residual:** This contract sees EVM receipts at the repayment address, not Diana finality or
  inbox ordering. It depends on both watchers validating those inputs off chain and on someone calling
  `sweep`. A prolonged rollup or network delay can charge honest watchers temporarily. The repayment
  window must allow time for the configured challenge window and ordinary withdrawal processing.
  Local EVM tests mock the two PQC precompiles. Node tests use real ML-DSA-87 signatures for the
  watcher message. The bonded vault and signer path have no live Diana evidence yet.

### T16. The EVM settlement contract trusting a wrong root

- **Mitigation:** `BergwachtSettlement.attest` stores a root only if the batch anchor's ML-DSA-87
  signature verifies with `pqcVerify` against the key the chain's registry holds for the rollup
  creator (`pqcKeyStatus`, possession proven). A forged root reverts (shown live). Anyone can re-run that with no key and no transaction: `bergwacht check-settlement <rollup> <batch>` (eth_call only). EVM
  transactions run in a scoped EVM window (a few transactions, a value cap, our contract as the
  only target) opened by a hybrid-signed native transaction, so a leaked ECDSA key of the settler
  can do almost nothing.
- **Residual:** the anchor proves *who signed* the root, not that it is *final*. Callers must use
  roots of batches past their challenge window (`bergwacht settle` only attests final batches: `assertFinal` in `src/settle.mjs`, called by the `settle` command in `bin/bergwacht.mjs` before anything is signed or simulated);
  a contract-side finality check would need a chain query precompile that the testnet lacks.
  The withdrawals tree uses SHAKE-256, not available in the EVM, so the contract verifies
  account balances, not withdrawals.
- **Residual (overwrite):** `attest` is open to anyone and the last call wins: it writes
  `settled[creator, layerId, batchIndex]` unconditionally. A validly signed anchor for a root that
  the chain later rejected, at a reused batch index, can overwrite an honest stored root. Live
  evidence, read-only: `BERGWACHT_DIR=$(mktemp -d) BERGWACHT_ROLLUP=bergwacht-1 node bin/bergwacht.mjs check-settlement bergwacht-1 0`
  replays the real anchor into the already-filled slot and the deployed contract accepts it
  (`✓ accepted: the contract takes the real anchor (ML-DSA-87 via pqcVerify)`), so there is no
  `AlreadyAttested` on chain. `test/settle.test.mjs` adds a source guard (the .sol text and the
  compiled ABI have no such guard); it is not proof of on-chain behaviour. Fix: an `AlreadyAttested`
  revert when the slot is already filled. That changes the contract, so it needs a redeploy; not
  done, nothing was deployed for this.

- **Staged fix (#265), not deployed:** a per-record key `(creator, layerId, batchIndex, stateRoot)`
  (two signed roots at one index become two records; `key` and `proveBalance` take the root) is
  written, compiled and tested on branch `worktree-265-settle-contract`. It changes the ABI, so it
  waits for a redeploy by a human; until then the overwrite above stays a residual of the deployed
  contract and `check-settlement` is unchanged.
- **Finality is read from Diana, not from the contract:** the web verifier (`web/verify.html`,
  `verifyReceipt` in src/verify-core.mjs; not the CLI `bergwacht verify`) shows a receipt's anchor as
  final (row `anchorFinal`) only when its root equals the root of the chain's finalized batch
  (`anchorFinality`, src/settle.mjs). A different root at that index is `root-mismatch` (NOT VALID);
  the same root with the window open or the batch rejected is `not-final` (headline "VALID · not
  final yet"); a failed or empty read is `unavailable` (headline "VALID · finality not checked").
  Only `final` reads as plain VALID. Tests: `test/settle.test.mjs`, `test/web-verify.test.mjs`.

### T17. The escrow no longer covers what the rollup owes (insolvency without a fraud proof)

- **Threat:** every batch can be a correct re-execution and still leave the rollup unable to pay,
  for example if the chain's escrow is drained or mis-accounted, or a deposit is credited on L2
  that never reached the escrow. No batch is wrong, so no fraud proof exists.
- **Mitigation:** on every sync the watchtower checks `deposit_pool ≥ Σ L2 balances + Σ withdrawals
  created and not yet paid out` ([`src/solvency.mjs`](src/solvency.mjs)). `deposit_pool` is the
  chain's own figure for uqor deposited into the rollup and not withdrawn (not `escrow_balance`,
  which is the stake-side pool: 9,900 QOR on `bergwacht-1`). Balances and withdrawals come from
  our own replay including posts not yet in a batch; paid-out withdrawals
  (`rdk_withdrawal_executed`) are not counted, since they already left the escrow. The ledger's
  withdrawal-counter pseudo-account is not a balance. `bergwacht status` prints
  `solvency: escrow X ≥ liabilities Y`; a breach is a red `SOLVENCY BREACH` line and a
  `solvency-breach` event in the log. The watch loop confirms the deficit with a second
  read. It reports one alert until a later check confirms the reserve has recovered.
  Tested for solvent, exactly solvent, short by 1 uqor and paid-out withdrawals.
- **Residual:** an alarm, not a fix: there is no on-chain action to take against it. It trusts the
  chain's `deposit_pool` field (we cross-checked it once against `rdk_rollup_deposit` events minus
  `rdk_withdrawal_executed`, but the watch loop does not recompute it). The invariant is
  one-sided: an escrow above the liabilities (an unbatched deposit before it is credited, a
  donation) is not flagged.

### T18. The operator stops batching (liveness)

- **Alert:** the watchtower logs `batch-delay` once for the oldest unbatched post when it
  has waited 120 blocks. A configured takeover limit also sets the alert limit. A wrong batch
  still standing is handled by the fraud check first.
- **Mitigation, escape hatch** (`bergwacht watch --takeover <blocks>`, `src/escape.mjs`). On a
  based qledger-v1 rollup submitter bonds are per account, so any account that bonds may submit
  the next batch. When posts have waited `<blocks>` without a batch, and no wrong batch is still
  standing, the watchtower bonds itself (1,000 QOR) and submits the batch its own replay computed.
  Takeover requires a successful replay in the current poll. Before submitting, the watchtower
  checks that the plan still starts at the same consumed inbox sequence and accumulator.
- **Live:** on `bergwacht-1` the watcher account (not the rollup's creator) bonded (tx `723E9237…`)
  and submitted batch 3 by hand (`1031FDA9…`), which shows the chain accepts a non-creator
  submitter. Then `watch --takeover 30`, with the operator idle, submitted batch 4 on its own
  (`24269A4E…`, `media/captures/17-escape.txt`). Its replay verified both. Later the persistent
  watchtower (`watch --subscribe --takeover 60`) batched posts #23–#24 the same way as batch 6
  (`894C0114…`, `media/captures/28-escape-live.txt`), and posts #25–#29 as batch 7 (`AD8520E6…`,
  submitted at height 11111589, `finalized_at` 11114050). All six watcher batches (3, 4, 6, 7, 10, 12) are unanchored;
  the public dashboard marks each batch anchored / unanchored from the chain's `state_anchored` events.
- **Why it grants no extra power:** a watchtower batch is an ordinary batch: anyone can challenge
  it for a full window and the watchtower's bond is slashed if it is wrong.
- **Residual:** whoever takes over needs 1,000 QOR of bond and pays fees; it never takes over
  while a wrong batch is standing (it challenges first). The chain anchors only batches that carry
  the creator's ML-DSA-87 anchor signature, and the RDK signs one only when the sender is the
  creator: for batch 3 `buildSettlementReceipt` answers "no anchor commits batch 3's state root
  yet (latest anchored height 2)". A watchtower batch therefore settles on QoreChain (fraud
  window, then final) but has no ML-DSA-87 anchor of its own. A batch whose root is new has no
  settlement receipt and no EVM attestation until the creator anchors that root; a batch that keeps
  an already-anchored root (batch 12 repeats batch 11's) verifies through the earlier anchor.
- **Residual, a withdrawal inside a takeover batch (drill, #263):** ben's 0.1 QOR was withdrawn in
  batch 10, submitted by the VPS standby 64 blocks / 94 s after the post. Until the one-hour window
  ended (batch 10 `finalized` at block 11168218) the user could not be paid by anyone: the chain
  refuses a withdrawal from a batch that is not final, and nothing shortens the window for a takeover
  batch. After that the user executed the withdrawal with its own Merkle proof (tx `B943BCF2…`), no
  operator batch needed. What the user can do meanwhile is a fast exit through a liquidity provider,
  which pays at once and collects later. What the user cannot do is ask the standby to hurry: the
  standby's batch is as challengeable as any other, so a wrong one would be rolled back and the
  withdrawal would wait for the next batch (`evidence/ONCHAIN.md`, "Failover drill").

### T19. Travel Rule data: who reads it, and what it proves

- **What is sealed, to whom:** for `bergwacht pay`, the instruction carries the FATF Travel Rule
  record in IVMS101 shape (`src/compliance.mjs`): originator and beneficiary name (natural person:
  family/given name, country of residence; legal person: legal name, LEI, country of
  registration) and both wallet addresses. It is sealed with ML-KEM-1024 to exactly the three
  envelope members — payer, payee, auditor — like the memo. The public sees only that a ~5.4–5.7 KB
  sealed post exists; a disclosure ticket (T13) reveals the Travel Rule record of that one payment
  to whoever holds the ticket. `exit` and `fastexit` carry no Travel Rule record (own-account
  withdrawal; the LP gets its "pay me here" instruction as before).
- **Mitigation for false or malformed data:** the checks are **sender-side** first: before
  anything is sent, the LEI must pass ISO 17442, an RF reference ISO 11649 (check digits 02–98),
  and every field has a sealed-byte limit and no control characters, so our client cannot push the
  post past the 6 KiB inbox limit (worst case 6,122 / 6,144 bytes, tested). A payer may use
  another client, so **`bergwacht audit` re-validates** every opened record with the same rules
  (`checkTravelRule`) and prints `TR INVALID: …` for one that fails; it flags a record whose
  originator wallet is not the wallet that hybrid-signed the post; and it replaces control
  characters (C0, DEL, C1) in all sealed text before printing, so a memo cannot drive the
  auditor's terminal. The camt.054 export carries names only from a record that passed
  re-validation, otherwise `NOTPROVIDED`; it never fills names from the auditor's local profiles.
- **Export:** `bergwacht audit --iso20022` writes names, wallet addresses, refs and memos in clear
  (camt.054 XML) to `evidence/` or stdout. That file leaves the sealed world: it is for the auditor's
  own systems, like a decrypted bank statement. User text is XML-escaped so a hostile memo or
  name cannot inject elements into it (tested).
- **Residual:** names are what the payer's profile says. Nothing checks them against an identity
  (no KYC, no VASP-to-VASP exchange such as TRISA/TRP), and a payer can lie about the beneficiary's
  name; the payee and the auditor can see the lie but the chain cannot. Compact keys and a size
  limit mean long legal names (> 50 bytes) do not fit. Profiles in the repo are fictional.
  The record has IVMS101 shape but is **not a complete IVMS101 Travel Rule dataset**. For one
  recipient, a natural-person originator can carry a geographic address or a date and place of
  birth (IVMS101 requires one of them) plus the name fields; countries are ISO 3166-1 alpha-2.
  `fit` (`src/ivms-full.mjs`) computes a lower bound of the signed post: compact JSON, the
  2420-byte ML-DSA-44 payer signature, one ML-KEM-1024 ciphertext (1568 bytes), the envelope
  overhead and the post header, without memo, ref and the fields `sealInstruction` adds. The
  function only accepts one recipient (any other count is refused without a size check) and
  only when that lower bound is within `QLEDGER_MAX_POST_BYTES` (6144). Both identifiers are
  accepted only when the lower bound still fits. A national ID or customer ID is still absent, and
  a legal person may come without an LEI.
  The payee learns the payer's name, which a plain on-chain transfer would not tell it.

### T20. The public dashboard host (bergwacht.nedovost.org = bergwacht.5-129-231-165.sslip.io)

- **Threat:** a public web host leaks a key, decrypts sealed instructions for anyone, serves files
  outside the site, or becomes an open relay that writes to QoreChain.
- **Mitigation:** no key in the dashboard's directory. With `BERGWACHT_PUBLIC=1` the server refuses to start if
  any role file is in `BERGWACHT_DIR`, answers 403 to the auditor view without reading the auditor
  account, and binds 127.0.0.1 behind Caddy. Static files: only `web/`, an extension allowlist,
  no dotfiles, real path checked (no `..`, encoded separators or symlinks out). The `/rpc/*` proxy
  has fixed upstreams (the public QoreChain REST, CometBFT RPC and EVM endpoints), GET/HEAD only for
  REST and CometBFT, and for CometBFT only single-segment read routes (`broadcast_*`, `unsafe_*`, sub-paths and
  encoded slashes refused). EVM accepts POST of read methods only (`eth_call`, `eth_getCode`, …;
  `eth_send*` refused). The upstream gets a body rebuilt from the checked `jsonrpc`/`id`/`method`/`params`
  fields, never the client's bytes, and a key that differs from these only in case (`"Method"`) is
  refused. This matters because geth reads keys case-insensitively and the last one wins. Every
  proxied answer is served as `application/json` with `nosniff` and a sandbox CSP, so the
  upstream's own HTML is never served as a page. Caps: 64 KiB request, 8 MiB answer,
  600 requests a minute per client. Tests: `test/server-public.test.mjs`.
- **Residual:** the page and its numbers come from our server; a judge who does not trust it
  re-runs the same reads with `bergwacht status` (Judge in 5 minutes). The proxy is an open read
  relay to public endpoints, rate-limited, not authenticated.
  Since #235 the same host also runs the armed watchtower (`bergwacht-watch.service`) with a hot
  testnet watcher key in its own directory (`~/.config/bergwacht-watch`, 700/600); the operator's
  and the auditor's keys are never on the host. A host compromise can stop the watchtower, spend
  the watcher's testnet QOR or submit unanchored escape-hatch batches (T18); it cannot forge a
  fraud verdict, because the chain re-executes every challenge itself. The watcher runs whatever
  branch the deploy clone follows (`main`, merged only on a reviewer verdict and green CI).

## Out of scope

- Hiding amounts or the L2 transaction graph (needs zk settlement).
- Mainnet: QoreChain's PQC precompiles and parts of the `rdk` module are testnet-only today.
- Endpoint security of the machines holding keys.
