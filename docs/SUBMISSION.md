# Project page: ready to paste

Texts and lists for the build.qorechain.io project page. Each claim points to a command, a file or
a transaction in this repository. Before pasting, check that the numbers marked *(live)* still match
the repository.

## Pitch (three sentences)

Bergwacht is a payment rollup on QoreChain: every payment settles in public, so anyone can
re-execute it and prove fraud, while its invoice reference and Travel Rule data ride in the same
transaction, sealed with ML-KEM-1024 to payer, payee and auditor. On testnet we lied four times on
purpose: every wrong root was rejected within two blocks with 1,000 QOR slashed, the chain upheld our
watchtower's own fraud proof for batch 8 in a drill we set up, and when posts waited at least 30 or
60 blocks with no operator batch, the watchtower batched them itself. The claims check in five
minutes with no keys: the browser verifier re-executes a batch and checks its ML-DSA-87 anchor
against the chain, and an EVM contract checks a batch anchor through `pqcVerify`.

## Links

- Live dashboard: https://bergwacht.nedovost.org (https://bergwacht.5-129-231-165.sslip.io is the
  same host under another name)
- Browser verifier (receipt, ticket, proof bundle): https://bergwacht.nedovost.org/verify.html
- Demo video (170 s, 1080p): https://bergwacht.nedovost.org/video/bergwacht-demo.mp4
- Cover image: https://bergwacht.nedovost.org/video/cover.png (`media/cover.png`)

## Testnet addresses

The FAQ says a transaction from an address that is not listed does not count. The portal takes
**at most 5 addresses**, so these are the five that carry the claims on the card. I checked each
address read-only against the chain on 2026-12-01: every transaction below was signed by the address
next to it and finished with `code=0`. The teammate confirmed his addresses to M1hairu on 2026-12-03.

Paste these into the **Testnet addresses** field. There is no re-check button: the portal
re-verifies the listed addresses on its own (the card's timeline shows "Newly verified on chain").

```
qor1mluuy0te6j5fg56p4tfg4s645jczemqn7laxrx
qor1ydnclwx5e88lsetuxfvku9ttejhxpys5h85h3x
qor1gxqtj9am0xkzyjuvcweaecrdyhnjp6muwm7c6h
qor16tgtpfmgkdnwjpjzfg80wvd55l7s7m6yq9953q
qor1axjetj549r9m490fpa0jvxfzn7jf3s64umsemh
```

Why these five: the operator created `bergwacht-1`, submitted the anchored batches and the three
wrong roots; the watcher holds the batch 8 fraud proof and the escape-hatch batches; the EVM settler
deployed BergwachtSettlement and BergwachtExitVault and registered its key with proof of possession;
ana signed the sealed payments and registered an ML-KEM-1024 key (KEM registry); the teammate's
address posts on `bergwacht-1`, so both members' transactions count. Left out: the auditor (KEM key,
rotation drill, and the second ExitVault quorum key: its attestation posts will not count on the
portal), ben (payee) and the teammate's other four addresses. Their rows stay in the table
below as evidence.

| Address | Role | Proof (explorer) |
|---|---|---|
| `qor1mluuy0te6j5fg56p4tfg4s645jczemqn7laxrx` | operator: created `bergwacht-1`, submits anchored batches | [00EDCAED65…](https://explore.qore.network/tx/00EDCAED6514C77F6C7A1967F1B93EA558E84A46557D75E184A0BBC7E5602AD8?network=testnet) (MsgSend) |
| `qor1ydnclwx5e88lsetuxfvku9ttejhxpys5h85h3x` | watcher: watchtower, escape-hatch batches, LP | [1031FDA907…](https://explore.qore.network/tx/1031FDA90703C581D0110E7383C5107F01C49E3DDA3AB7CCD2DD1F4250BAC498?network=testnet) (MsgSubmitBatch, batch 3) |
| `qor1dc5hpum3874xecpm0ueqvjttxddvakwu0wl3y4` | auditor: ML-KEM-1024 key, rotation drill | [1E37FFB9DF…](https://explore.qore.network/tx/1E37FFB9DFA1BE8C9052C23E3E2C4860C94AAE97F8708124C7C250951B7E96DB?network=testnet) (MsgRegisterKEMKey) |
| `qor16tgtpfmgkdnwjpjzfg80wvd55l7s7m6yq9953q` | ana: payer | [375D7F19E3…](https://explore.qore.network/tx/375D7F19E3CB67ACE15878A70EEF27931E3897E3FAD07CBFF0BEB04E1FF9F719?network=testnet) (MsgRegisterKEMKey) |
| `qor1l9f6jnuwa6amsq6tdp7elu7vkfx0r7rk8q5lq4` | ben: payee | [00844077E8…](https://explore.qore.network/tx/00844077E8F3565A70F1829356B3A1F599F952D27F05BA10D06C8FF68FF02A16?network=testnet) (MsgRegisterKEMKey) |
| `qor1gxqtj9am0xkzyjuvcweaecrdyhnjp6muwm7c6h` | EVM settler (unified with `0x4180B917bB79aC224b8CC3B3DcE06d25E720Eb7C`) | [FDE04B6B8C…](https://explore.qore.network/tx/FDE04B6B8C2E1F6F8F3DE9689F81BE1B4E33E23C72B11275811C583C64F7EAA6?network=testnet) (MsgRegisterPQCKeyV2) |
| `qor1axjetj549r9m490fpa0jvxfzn7jf3s64umsemh` | teammate: posts on `bergwacht-1` (shared mode) | [4E48826386…](https://explore.qore.network/tx/4E488263868EACEC504C907FE7600E463B78C591A5E6C56727D172A771EE5F6C?network=testnet) (MsgPostRollupData) |
| `qor12ezw6h7uha7wg7c6eec8eqfkx08lqrxlau7ucp` | teammate: posts on `bergwacht-1` | [11E9AB4974…](https://explore.qore.network/tx/11E9AB49748E2A4F17942984C93E9FF09DBF24F4AC7F8D858375B42E84AC1D03?network=testnet) (MsgPostRollupData) |
| `qor1ky88acuxx8sdw88ytqaahyznp6ujg0ttz29yyh` | teammate: deposit into `bergwacht-1` | [ABA4A629C0…](https://explore.qore.network/tx/ABA4A629C05370B7B94078FE50CE677B5591F1E32687D66F7EC377289DEED55E?network=testnet) (MsgDepositToRollup) |
| `qor1tnl4tx0tgvnr8grk8g09vs5el79jycwm3u7pcp` | teammate: funded by `qor1ky88…` | [DD85C3EF2B…](https://explore.qore.network/tx/DD85C3EF2B15588876CDFD087FB172E91D25514977546B8C95FBE7CC07734FF5?network=testnet) (MsgRegisterPQCKeyV2) |
| `qor1hy72nkr0f75fcy5x8tc2mnrw04k82yeefsxt6e` | teammate: funded by `qor1ky88…` | [A222A35203…](https://explore.qore.network/tx/A222A35203AE6ACF1B1EA9DB06B3132C250958FB40281920DD687BD671AA759C?network=testnet) (MsgRegisterPQCKeyV2) |

The teammate's addresses come from the `bergwacht-1` inbox (posts #25–#29, heights
11111522–11111537) and from the two transfers out of `qor1ky88…` (heights 11111481 and 11111484).

**Contracts on QoreChain's EVM** (chain id 9800): BergwachtSettlement
`0x6feb4dbd8862cf19fae74cd4c77598631e243dea`, deploy tx
`0x707479e6a783a3f268bdc538a8bf6af2d81060ac1d19c6a9e8c8549b7d95c503`. The page has no
contract-address field, so it goes in the description. The FAQ asks for "link the deployment in your
README", and the README already does.

**Rollup:** `bergwacht-1` (optimistic, `qledger-v1`, based sequencing). The full list of
transactions is in [`evidence/ONCHAIN.md`](../evidence/ONCHAIN.md).

## Tagline

The card's tagline field. The watchtower runs as a service on one VPS, so the tagline says who can
run it rather than how long it runs:

```
A post-quantum payment rollup: public settlement, ML-KEM-sealed payment instructions, a watchtower anyone can run.
```

## Description (as on the card)

Pasted into the card's **Description** field on 2026-12-03. The sections after it are the long form
with sources.

```
Businesses want rollups for payments, but they can't put invoices, bank details and counterparties on a public chain, and anything encrypted today with classical key exchange can be harvested now and decrypted after Q-Day. Making the whole rollup private breaks what keeps it honest: anyone must be able to re-execute it and prove fraud.

Bergwacht splits every payment in two and posts both to the same based inbox on QoreChain, in ONE hybrid-signed transaction:
- the L2 transfer (qledger-v1, ML-DSA-44): public amounts, so anyone can re-execute it, prove fraud on it and withdraw from it;
- a sealed instruction (RF creditor reference, memo, IVMS101 Travel Rule data) encrypted with ML-KEM-1024 to the payer, the payee and an auditor, with keys from QoreChain's on-chain KEM registry.
Nobody can attach a note to someone else's payment: seven binding rules, each pinned by a test (THREAT_MODEL T6). A disclosure ticket opens exactly one payment for a regulator; the others stay sealed.

Live on testnet as bergwacht-1 (every hash in evidence/ONCHAIN.md):
- Detection: our operator published three wrong roots on purpose (batches 1, 2, 5). Watchtowers not run by us got all three rejected 1-2 blocks after submission and the operator's bond slashed; our replay agreed each time.
- Fraud proof: our own watchtower's fraud proof was upheld for batch 8 in a drill we set up; the chain named it challenger and paid it 500 QOR of the slashed bond.
- Liveness: the watchtower account submitted batch 3 by hand, then batches 4, 6 and 7 from its own replay after posts had waited 30 or 60 blocks with no operator batch (escape hatch); all four are finalized on chain.
- Hybrid signatures: every batch transaction carries ML-DSA-87 next to secp256k1. With a stolen classical key the chain still refuses a transfer and an inbox post, and a stolen key cannot be smuggled in as a co-signer.
- EVM: a settlement contract checks the batch anchor's ML-DSA-87 signature with the pqcVerify precompile; BergwachtExitVault (0x8049a4d8d44221b4f38dc20109fe723f479a6a15) paid two fast exits on Diana.
- Network board: the same replay re-executed 378 batches on 14 based qledger-v1 rollups, ours included, with the chain's own roots, 0 fraud found.
- Upstream: replaying our batches showed the RDK's generic validator flags honest qledger-v1 batches; reported with a fixture and a regression test as qorechain/qorechain-rdk#6.

Check it in five minutes, read-only, no keys:
- Browser verifier (receipt, disclosure ticket, proof bundle): https://bergwacht.nedovost.org/verify.html
- Live dashboard: https://bergwacht.nedovost.org
- "Judge in 5 minutes" in the README.
```

## How it's made (as on the card)

Pasted into the card's **How it's made** field on 2026-12-03.

```
Node.js 22, ES modules, no build step, on @qorechain/rdk 0.9.0 and @qorechain/sdk, testnet qorechain-diana. Built by two people in about 1.5 days.

Rollup: optimistic, qledger-v1, based sequencing. createRollup, bond, deposits, postRollupData, submitBatch with an ML-DSA-87 anchor, challengeBatch with fraud proofs, executeWithdrawal with Merkle proofs, settlement receipts verified against the chain.

Sealed instructions: RDK sealEnvelope, ML-KEM-1024 to payer, payee and auditor, keys read from the on-chain KEM registry (registerKemKey / getKemKey). Fresh content key, AES-256-GCM, header as AAD. Instruction and L2 tx go as two messages of ONE hybrid-signed tx, so both come from the same poster at consecutive inbox sequences; the verifier binds them by poster and SHA-256, then checks amount and payee.

Watchtower: keeps its own state and re-executes each batch with executeQledger; on a wrong root it builds a fraud proof and calls challengeBatch; if the operator stalls it submits batches itself; it also reports payments not sealed to the auditor. Inbox ranges are checked against the chain's accumulator. It runs as a systemd service on our VPS; anyone can run the keyless replay.

EVM: Solidity settlement contract using the pqcVerify precompile, and BergwachtExitVault for fast exits (quorum of two ML-DSA-87 keys), deployed through scoped EVM windows.

Cryptography: ML-KEM-1024 (envelopes), ML-DSA-44 (L2 accounts), ML-DSA-87 (batch anchors and every L1 tx, hybrid with secp256k1), all listed in a CycloneDX 1.6 CBOM that a test enforces.

What was hard:
- The first design put an ML-DSA-44 signature inside the envelope: 10.2 KB, over the 6 KiB inbox limit. We moved to the atomic pair.
- The RDK's generic transitionRootValidator flags honest qledger-v1 batches, so the watchtower uses an exact replay that reproduces the chain's roots byte for byte. We reported the gap upstream (qorechain/qorechain-rdk#6).
- The chain's batch listing hides rejected batches, so the watchtower probes the gaps to find them.

AI-native process as code: every change is a GitHub issue in its own git worktree; a test is committed red first; a fresh-context reviewer agent sees only the diff and a PR merges on its verdict and green CI; hooks refuse edits outside a taken issue; a jury agent scores the repo and its findings become issues (AI_USAGE.md).

Security: THREAT_MODEL.md covers 20 threats (T1-T20) with residual risks; offline node:test suite; mutation passes on the security code; red-team runner (redteam/).

Honest limits: batches submitted by the escape hatch carry no PQC anchor; the ExitVault quorum is our own two keys and its relayer is a script; the camt.054 export is not validated against the XSD.
```

## Short description (one line)

A post-quantum payment rollup on QoreChain, built by two students in about 1.5 days. Payments settle
in public; invoice and Travel Rule data ride next to each payment, sealed with ML-KEM-1024. A
watchtower anyone can run re-executes the rollup and proves fraud.

## What it does (long form, with sources)

Businesses want rollups for payments, but they cannot put invoices, bank references and
counterparty names on a public chain. Anything encrypted today with classical key exchange can be
stored now and decrypted after Q-Day. Making the whole rollup private breaks the thing that keeps
it honest: anyone must be able to re-execute it and prove fraud.

Bergwacht splits every payment in two:

- **The L2 transfer is public.** It carries the amount and accounts, is signed with ML-DSA-44, and
  anyone can re-execute it, prove fraud on it and withdraw from it.
- **The instruction is sealed.** It carries the RF creditor reference, the memo and the IVMS101
  Travel Rule data, sealed with ML-KEM-1024 to the payer, the payee and an auditor whose keys come
  from QoreChain's on-chain KEM registry.

Both go into the rollup inbox as **two messages of one hybrid-signed QoreChain transaction**, so
nobody can attach a note to someone else's payment. Seven binding rules are each pinned by a test
(THREAT_MODEL T6).

Live on testnet as `bergwacht-1`:

- **Watchtower: detection.** It re-executes every batch from the chain; anyone can run it without
  keys. Our operator published three wrong roots on purpose (batches 1, 2 and 5). Watchtowers not
  run by us got all three rejected 1–2 blocks after
  submission and the operator's bond slashed, and our replay agreed each time (`evidence/ONCHAIN.md`).
  That is proof, from accounts that are not ours, that every batch is publicly checkable.
- **Watchtower: proof.** Our own fraud proof was upheld once, for batch 8, in a drill we set up:
  the wrong root and our fraud proof went in one transaction (`4BEAC716…`; authz, signed by the
  watchtower alone), so nobody could land in between. The chain named our watchtower as challenger
  and paid it 500 QOR of the slashed bond (`evidence/atomic-drill-bergwacht-1-batch8.json`). It
  proves the proof path end to end, not that we win a race.
- **Where the watchtower runs.** The armed watchtower (`bergwacht watch --subscribe --takeover 60`,
  which holds the watcher key) runs on our VPS as a systemd service (`deploy/vps/`), next to the
  keyless replay behind the dashboard; anyone can run the same replay without keys.
- **Hybrid signatures.** Every transaction that submitted a batch, the watchtower's included,
  carries an ML-DSA-87 signature next to secp256k1; the testnet runs
  `hybrid_signature_mode=required`. "Unanchored" means a batch has no creator's multilayer anchor,
  not that it is unsigned.
- **Co-signer probe.** A stolen secp256k1 key cannot be smuggled in as a second signer of
  someone else's hybrid tx either: the chain checks the ML-DSA-87 signature of every
  PQC-registered signer (`evidence/cosigner-probe.json`).
- **Watchtower: liveness (escape hatch).** Batching went on without the operator: the watchtower
  account submitted batch 3 by hand, then batches 4, 6 and 7 from its own replay, each after posts
  had waited at least 30 or 60 blocks (`--takeover`) with no operator batch (unanchored, THREAT_MODEL T18). All four are `finalized` on chain (`finalized_at` 11112359, 11112437, 11113415 and 11114050; check
  them with `curl https://api-testnet.qore.host/qorechain/rdk/v1/batch/bergwacht-1/3`, and /4, /6,
  /7).
- **Disclosure ticket.** It opens exactly one payment for a regulator. The other payments stay
  sealed.
- **Stolen-key probe** (`bergwacht qday`). With a stolen classical key, the chain still refuses a
  transfer and an inbox post. The inbox post was tried on the shared rollup `setoff-1`.
- **EVM settlement contract.** It checks the batch anchor's ML-DSA-87 signature with the
  `pqcVerify` precompile.
- **Fast exit.** An LP pays before finality (hand cycle on `bergwacht-1`), and
  `BergwachtExitVault` on Diana (`0x8049a4d8d44221b4f38dc20109fe723f479a6a15`) ran two automated
  exits; hashes in [`evidence/ONCHAIN-fast-exits.md`](../evidence/ONCHAIN-fast-exits.md).
- **Network board.** It re-executes every based `qledger-v1` rollup whose history the node still
  serves (up to 6,000 posts): 15 of 21 based rollups in the snapshot. Snapshot at
  height 11114149 (2026-12-01 23:22 UTC, `evidence/network-board.json`): 23 rollups listed, 14 with
  batches, 378 batches re-executed with the chain's own roots, 0 fraud found; 8 rollups skipped
  (2 not based, 5 with history pruned by the node, 1 over 6,000 posts). "Fraud" counts standing
  batches our replay disputes; batches the chain already rejected are not counted. The chain's batch listing hides rejected
  batches; the per-row `rejected` field is the number our watchtower finds by probing the gaps and
  past the last listed index (they are left out of `batches`, `verified` and `fraud`). *(live:
  `bergwacht board --compare evidence/network-board.json`)*

A judge can check all of it in five minutes, read-only, with no keys: see "Judge in 5 minutes" in
the README.

## How it's made (long form)

- **Stack.** Node.js 22, ES modules, no build step. `@qorechain/rdk` 0.9.0 for the rollup: create,
  bond, post, `submitBatch`, `challengeBatch`, withdrawals, settlement receipts, fraud proofs.
  `@qorechain/sdk` for hybrid signing and the PQC precompiles. `@noble/post-quantum` for ML-KEM
  and ML-DSA. One Solidity contract, compiled with `solc` and deployed through scoped EVM windows.
- **Watchtower.** It replays the inbox with the RDK's own `executeQledger`. We found that the
  generic root validator flags honest `qledger-v1` batches, so we built the watchtower on an exact
  replay that reproduces the chain's roots byte for byte. Inbox ranges are checked against the
  chain's accumulator.
- **Cryptography.**
  - ML-KEM-1024 sealed envelopes, with the header bound as AES-GCM associated data.
  - ML-DSA-44 for L2 accounts. A payer signature on an instruction is optional: `bergwacht pay`
    does not sign instructions; the signed form (one recipient) is covered by offline tests only.
  - ML-DSA-87 for batch anchors and every L1 transaction (hybrid with secp256k1).
  - All of it is listed in a CycloneDX 1.6 CBOM (`cbom.json`) that a test enforces.
- **Built AI-native, with humans owning the architecture.** Agents wrote most of the files;
  the team locked the protocol shape (public settlement + ML-KEM-sealed instructions, binding
  rules, own-replay watchtower) and every judgement call. Details: [`AI_USAGE.md`](../AI_USAGE.md).
  - Every change is a GitHub issue, worked in its own git worktree.
  - A test is committed red first, then the code.
  - A fresh-context reviewer agent sees only the diff. A PR merges on its verdict and green CI.
    The verdict is enforced by rule, not by GitHub. One exception, #50, was reviewed after the
    merge and fixed in #58 (`AI_USAGE.md`).
  - Hooks refuse edits outside a taken issue. `main` is protected.
  - A jury agent scores the repository from its artifacts, and its findings become issues.
  - Reviews caught real bugs before merge, each with a red test and a fix commit (`AI_USAGE.md`).
  - The team's people and their agent sessions worked in parallel, coordinating through issue comments.
- **Tests.** *(live: `npm test`)* offline tests for sealing, binding, replay, the watchtower, the
  escape hatch, solvency and the CBOM. Mutation passes run on the process guard
  (`scripts/mutations.sh`, 12/12) and on the security code (`scripts/mutations-security.sh`, 20/20). The red-team runner
  (`redteam/RESULTS.md` is a snapshot generated 1 Dec 2026, 23:18 UTC; rerun `node redteam/run.mjs`) counts attacks, controls, static checks and model checks separately.
- **Honest limits.** These are stated in the repository (README, THREAT_MODEL residuals, code
  comments):
  - Batches submitted by the escape hatch carry no PQC anchor.
  - The `attest` contract is permissionless.
  - The camt.054 export is not validated against the XSD.
  - Instant-exit modules beyond the live Diana ExitVault path are tested offline; the bonded
    exit pool has no published Diana deployment yet. Live ExitVault: `0x8049…6a15`, two exits in
    [`evidence/ONCHAIN-fast-exits.md`](../evidence/ONCHAIN-fast-exits.md).

## Form checklist

- Category: **Protocol Builders**. Special awards: **AI-Native** (`AI_USAGE.md` in the
  repository) and **Quantum Campus**, only if every member is a student. You confirm that; the
  repository cannot.
- Repository: public, Apache-2.0 (`LICENSE`), README, cover image (`media/cover.png`, 1920×1080).
- Video: up to 3 minutes. It is recorded last, once everything else is final.
- Kits and network features to tick: rdk (optimistic rollup, `qledger-v1`, based sequencing),
  ML-DSA-87 / ML-DSA-44, ML-KEM-1024 KEM registry, settlement receipts, fraud proofs, EVM with the
  `pqcVerify` / `pqcKeyStatus` precompiles. Match these to the exact labels on the form.
- GitHub App: install it from **My space** so commits show in the feed. It is recommended, not
  required.
