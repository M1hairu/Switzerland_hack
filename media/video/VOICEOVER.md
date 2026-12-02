# Bergwacht demo — voiceover script (v2, #231)

Read in English, calm, about 140 words a minute. Each line starts at its timecode and fits its slot
(checked at 2.3 words a second); a pause is better than a rush. Total 2:50.

How to record: play https://bergwacht.nedovost.org/video/bergwacht-demo.mp4 with the sound off and
read along into a phone voice memo, **one take for the whole video**, starting the recording at 0:00.
A quiet room, the phone about 20 cm away. Send the one file; it is laid under the picture from 0:00
with `VOICE=<file> node media/video/assemble.mjs` (padded or cut to 2:50).

| time | shot | say |
|---|---|---|
| 0:00 | cover | Bergwacht: a payment rollup on QoreChain, built for Q-Day. |
| 0:05 | the problem | Businesses can't put invoices on a public chain. And what is sealed with today's key exchange can be opened once quantum computers break it. |
| 0:12 | pay | Ana pays Ben for a cheese order, with an invoice reference. |
| 0:18 | pay | The reference is sealed with ML-KEM-1024, to payer, payee and auditor. |
| 0:23 | pay | One hybrid-signed transaction carries both. |
| 0:27 | public view | The public sees only ciphertext. |
| 0:34 | auditor view | The auditor, on their own machine, opens the same payment. |
| 0:43 | fraud card | Anyone can check settlement. Four times we posted a wrong root on purpose. Each time it was proved wrong, and our bond was slashed. |
| 0:52 | drill tx | The fourth time, the wrong root and our watchtower's fraud proof went into one transaction. |
| 1:00 | drill tx | The chain upheld the proof. Our watchtower took the reward. |
| 1:07 | judge | Our judge script runs six checks against the chain, with no keys. Row four names our watchtower. |
| 1:17 | batches | Every batch is re-executed by our own replay. |
| 1:24 | ticket | A disclosure ticket opens exactly one payment, |
| 1:30 | ticket | and the browser checks it against the chain. Valid. |
| 1:37 | ticket | Flip one bit: not valid. |
| 1:44 | proof bundle | A proof bundle makes a whole batch portable. |
| 1:52 | proof bundle | Matched against the chain's record. One bit flipped: not valid. |
| 1:59 | settlement | On the EVM side, a contract checks the anchor with pqcVerify. A forgery reverts. |
| 2:06 | stolen key | Steal Ana's classical key: it moves nothing. The chain refuses classical-only transactions. |
| 2:15 | stolen key | As a second signer, it is refused too. |
| 2:22 | escape hatch | When the operator went quiet, the watcher submitted the batches itself — |
| 2:29 | escape hatch | all final. |
| 2:36 | network board | We re-execute other teams' rollups as well. No fraud found. |
| 2:43 | outro | Bergwacht. Private payments, public proof. Check it yourself at bergwacht dot nedovost dot org. |
