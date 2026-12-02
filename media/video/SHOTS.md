# Bergwacht demo — shot list (draft for #154)

**Draft. The owner approves it or re-records it.** Every shot below is real: captured CLI output from
the testnet run (`media/captures/`), read-only commands run on 2 Dec 2026 (`media/video/live/`), the
live site, or the dashboard run locally with the auditor's key. Nothing is mocked; no transaction
was sent to make the video.

The table is the single source: `media/video/record.mjs` records each **take**, `media/video/assemble.mjs`
cuts the shots out of the takes in order (rows that share a take are consecutive pieces of one
recording) and burns the caption in; `test/demo-video.test.mjs` checks the total (≤ 180 s), the
caption length (≤ 12 words) and that every file named here exists.

| id | s | take | kicker | source | caption |
|---|---|---|---|---|---|
| 01 | 6 | cover | Bergwacht · QoreChain testnet | `media/cover.png`, slow push-in (ffmpeg zoompan) | Bergwacht — a post-quantum payment rollup on QoreChain |
| 02 | 8 | card-problem | 01 · The problem | card `media/video/card.html` (`#problem`) | — |
| 03a | 5 | term-pay | 02 · Pay · CLI output from the testnet run | `bergwacht pay ana ben 0.03 --ref RF18539007547034 --memo "cheese order, Travel Rule demo"` → `media/captures/25-pay-rf.txt` | Ana pays Ben for cheese, with an RF invoice reference. |
| 03b | 5 | term-pay | 02 · Pay · CLI output from the testnet run | same take | Reference and Travel Rule data sealed with ML-KEM-1024 to payer, payee, auditor. |
| 03c | 5 | term-pay | 02 · Pay · CLI output from the testnet run | same take | One hybrid-signed transaction carries the sealed instruction and the L2 transfer. |
| 04a | 8 | web-public | 03 · Public view · live site | https://bergwacht.5-129-231-165.sslip.io inbox, Public view, rows #24 / #23 | The public sees only sealed blobs: 5.6 KB of ML-KEM-1024 ciphertext. |
| 04b | 10 | web-auditor | 03 · Auditor view · dashboard run locally with the auditor's key | `BERGWACHT_ROLLUP=bergwacht-1 PORT=8795 node src/server.mjs` → http://127.0.0.1:8795, Public view → Auditor view, row #23 | The auditor's own machine opens the same payment: reference, amount, memo. |
| 05a | 9 | card-fraud | 04 · Fraud on the live testnet · `evidence/ONCHAIN.md` | card `media/video/card.html` (`#fraud`), the fixed wording of the claim | — |
| 05b | 10 | term-fraud | 04 · Fraud · CLI output from the testnet run | `bergwacht cheat` → `media/captures/22-cheat.txt`; `bergwacht cheat` → `media/captures/24-cheat5.txt`; `bergwacht watch` → `media/captures/23-race.txt` | Batches published with a wrong root, then proved wrong by another watchtower. |
| 05c | 9 | web-batches | 04 · Fraud · live site | https://bergwacht.5-129-231-165.sslip.io settlement batches (rejected roots of batches 5, 2, 1) + watchtower log | Every batch re-executed by our own replay; three wrong roots rejected. |
| 06a | 8 | web-ticket | 05 · Disclosure · live /verify.html | https://bergwacht.5-129-231-165.sslip.io/verify.html → `evidence/ticket-bergwacht-1-23.json` | The regulator gets one payment. No key is handed over. |
| 06b | 7 | web-ticket | 05 · Disclosure · live /verify.html | same take, the six checks and the disclosed payment | Six checks against QoreChain, in the browser: VALID. |
| 06c | 7 | web-ticket | 05 · Disclosure · live /verify.html | same take, "Flip one bit and re-check" | Flip one bit of the ticket: NOT VALID. |
| 07a | 9 | web-receipt | 06 · Settlement · live /verify.html | https://bergwacht.5-129-231-165.sslip.io/verify.html → `evidence/receipt-bergwacht-1-batch0.json`, then "Flip one bit and re-check" | Batch 0's settlement receipt, ML-DSA-87 anchor: VALID; one bit flipped: NOT VALID. |
| 07b | 6 | term-settle | 06 · Settlement · read-only, run 2 Dec 2026 | `bergwacht check-settlement bergwacht-1 0` → `media/video/live/check-settlement.txt` | The EVM contract checks the anchor with pqcVerify; a one-bit forgery reverts. |
| 08 | 10 | term-qday | 07 · Q-Day · CLI output from the testnet run | `bergwacht qday` → `media/captures/05-qday.txt` | A stolen secp256k1 key moves nothing: classical-only transactions are refused. |
| 09a | 8 | term-escape | 08 · The watch batches too · CLI output | `bergwacht watch` → `media/captures/28-escape-live.txt` | The watcher account submitted batches 3, 4, 6 and 7 itself — |
| 09b | 4 | web-watchlog | 08 · The watch batches too · live site | https://bergwacht.5-129-231-165.sslip.io batches 7, 6, 4, 3 (unanchored, finalized) | — all final. |
| 09c | 3 | web-watchlog | 08 · The watch batches too · live site | same take: Parties, watcher "submitted batches without the creator's anchor: 3, 4, 6, 7" (no caption: the row is the caption) | — |
| 10 | 10 | web-board | 09 · Network board · live site | https://bergwacht.5-129-231-165.sslip.io → Network board tab (`evidence/network-board.json`) | Our watchtower re-executes every based rollup on the testnet. |
| 11 | 8 | card-outro | Build Before Q-Day · Protocol Builders | card `media/video/card.html` (`#outro`) | — |

Total: 155 s.

## Live read-only output used above

`media/video/live/` holds what these commands printed on 2 Dec 2026 (no key, no transaction):

```
BERGWACHT_DIR=$(mktemp -d) BERGWACHT_ROLLUP=bergwacht-1 FORCE_COLOR=1 node bin/bergwacht.mjs status
… verify evidence/receipt-bergwacht-1-batch0.json
… check-ticket evidence/ticket-bergwacht-1-23.json
… check-settlement bergwacht-1 0
```

`bash media/video/capture-live.sh` runs them again.

## Rebuild the draft

```
# once, outside the repo (no new dependency in package.json):
mkdir -p ~/pw && cd ~/pw && npm init -y && npm i playwright@1.65.2
export PW=~/pw/node_modules/playwright/index.mjs
# the auditor view needs the local dashboard (the owner's keys stay in ~/.config/bergwacht):
BERGWACHT_ROLLUP=bergwacht-1 PORT=8795 node src/server.mjs &
node media/video/record.mjs            # every take → media/out/video-work/*.webm (or: record.mjs term-pay web-ticket)
node media/video/assemble.mjs          # → media/out/bergwacht-demo-draft.mp4
```

Re-recording by hand: follow the table top to bottom; each row's source says what to open or
type, and the caption is what the shot should make obvious. Captions are bottom-left, ≤ 12 words.
