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
| Payment instructions (ref, memo, counterparty details) | sealed posts in the rollup inbox |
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
  (`bergwacht watch`) re-executes every batch with the chain's own transition rule
  (`transitionRootValidator`) and, on a mismatch, sends `challengeBatch` with a fraud proof
  (`fraudProofForBatch`). The chain re-executes the batch itself, rejects it and slashes the
  submitter bond: half burned, half to the challenger.
- **Demo:** `bergwacht cheat` flips one bit of an honest root; `bergwacht watch` catches it.
- **Residual:** safety needs at least one honest, live watchtower within the window. The testnet
  already runs independent ones, and anyone can run ours.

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

### T5. Harvest-now-decrypt-later on payment details

- **Mitigation:** instructions are sealed with ML-KEM-1024 (FIPS 203) to keys published in
  QoreChain's KEM registry (the RDK's `sealEnvelope`). A fresh 32-byte content key encrypts the
  body with AES-256-GCM, with the whole envelope header (recipients, fingerprints, KEM
  ciphertexts, key commitment) as associated data. For each recipient the content key is wrapped
  under a key derived from that recipient's ML-KEM-1024 shared secret together with
  `(chain id, rollup id, epoch, member)`. No classical key exchange is involved, so a quantum
  adversary has nothing to break; AES-256 keeps ~128-bit security against Grover.
- **Residual:** amounts, L2 account ids, timing and the number of recipients are public by design:
  they are what makes fraud proofs possible. Bergwacht hides *why* and *to whom in the real
  world*, not *how much between which L2 accounts*. Full amount privacy needs a zk rollup
  (QoreChain's `encapsulated` privacy mode), which is out of scope for this build.

### T6. Someone attaches a false instruction to another user's payment

Example: Mallory posts an instruction saying Ana's payment to Ben was for "INV-FAKE".

- **Mitigation:** the payer sends the sealed instruction and the L2 transaction as **two messages
  of one QoreChain transaction**, hybrid-signed by the payer's wallet. They land atomically, from
  the same poster, at consecutive inbox sequences. A verifier (`pairInstructions`) binds an
  instruction only to the very next entry, only if it has the same poster and its SHA-256 equals
  the hash the instruction names; then it checks the decrypted amount and payee against the L2
  transaction. Mallory cannot produce a post from Ana's wallet.
- **Front-running:** Mallory may copy Ana's L2 transaction from the mempool and post it first with
  her own instruction. Then Mallory's pair has Mallory as poster, Ana's own pair fails to bind
  ("next L2 transaction has another poster" or a duplicate nonce), and the watchtower reports a
  payment without a valid instruction. The money still moves exactly as Ana signed; only the
  annotation is disputed, and it is never attributed to Ana.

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
- **Residual:** a compromised wallet can rotate its KEM key; later instructions then go to the
  new key. Old instructions stay readable only with the old key.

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

## Out of scope

- Hiding amounts or the L2 transaction graph (needs zk settlement).
- Liveness against an operator that stops batching (users' posts stay in the inbox; a forced
  exit path would be the next step).
- Mainnet: QoreChain's PQC precompiles and parts of the `rdk` module are testnet-only today.
- Endpoint security of the machines holding keys.
