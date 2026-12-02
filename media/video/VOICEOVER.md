# Bergwacht demo — voiceover script (v2, #231)

Read in English, calm and unhurried, about 140 words a minute. Each block starts at its timecode
and should end a little before the next one; a pause is better than a rush. Total 2:50.

How to record: play `media/out/bergwacht-demo.mp4` on one screen with sound off and read along
into a phone voice memo or any recorder, one take for the whole video (or one file per block,
named `01.m4a`, `02.m4a`, …). A quiet room, the phone ~20 cm away. Send the file(s); they are laid
under the picture with `VOICE=<file> node media/video/assemble.mjs`.

| time | shot | say |
|---|---|---|
| 0:00 | cover | **Bergwacht. A payment rollup on QoreChain, built for the day quantum computers break today's cryptography.** |
| 0:05 | the problem | Businesses can't put invoices and counterparties on a public chain. And classical encryption won't save them: anything stored today can be decrypted on Q-Day. |
| 0:12 | pay | Ana pays Ben for a cheese order, with a real invoice reference. |
| 0:18 | pay | The reference and the Travel Rule data are sealed with ML-KEM-1024, to the payer, the payee and the auditor. |
| 0:23 | pay | One hybrid-signed transaction carries both: the sealed instruction and the payment. |
| 0:27 | public view | The public sees only ciphertext: five-point-six kilobytes of it. |
| 0:34 | auditor view | The auditor, on their own machine, opens the same payment: the reference, the amount, the memo. |
| 0:43 | fraud card | Settlement is public, so anyone can check it. We tested that: four times we published a batch with a deliberately wrong root. Every time it was proved wrong on chain, and our bond was slashed. |
| 0:52 | drill tx | The fourth time, batch eight, the wrong root and our watchtower's fraud proof went into one transaction. |
| 1:00 | drill tx | The chain re-executed it and upheld the proof. The challenger is our watchtower; it took the reward. |
| 1:07 | judge | Our judge script runs six checks against the chain, with no keys. Row four names our watchtower. |
| 1:17 | batches | On the dashboard, every batch is re-executed by our own replay. Four wrong roots, four rejections. |
| 1:24 | ticket | Disclosure: a ticket carries a key that opens exactly one payment, |
| 1:30 | ticket | and the browser checks it against QoreChain itself. Six checks. Valid. |
| 1:37 | ticket | Flip a single bit, and it is not valid. |
| 1:44 | proof bundle | A proof bundle makes a whole batch portable: its parts, its root chain, and a re-execution. |
| 1:52 | proof bundle | It is matched against the chain's own record. One bit flipped: not valid. |
| 1:59 | settlement | On the EVM side, a contract checks the batch anchor's ML-DSA signature with pqcVerify. A forged one reverts. |
| 2:06 | stolen key | Now steal Ana's classical key. It moves nothing: the chain refuses classical-only transactions. |
| 2:15 | stolen key | Smuggle the stolen key in as a second signer: refused as well. |
| 2:22 | escape hatch | And if the operator goes silent, the watchtower doesn't wait. It submitted batches three, four, six and seven itself — |
| 2:29 | escape hatch | all final. |
| 2:36 | network board | Our watchtower also re-executes every other rollup on the testnet. |
| 2:43 | outro | Bergwacht. Private payments, public proof, and a watch that never sleeps. Everything you saw checks out on chain. |
