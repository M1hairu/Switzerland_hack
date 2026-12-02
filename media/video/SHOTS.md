# Bergwacht demo — shot list (final, #224)

Every shot below is real: captured CLI output from the testnet run (`media/captures/`), read-only
commands run on 2 Dec 2026 (`media/video/live/`), the live site, or the dashboard run locally with the
auditor's key. Nothing is mocked; no transaction was sent to make the video.

"As Recordly" (#224): browser takes are framed as a window on the brand backdrop
(`media/video/frame.html`), and the camera zooms to where the action is (keyframes logged by
`record.mjs`, eased zoom in `assemble.mjs`).

The table is the single source: `media/video/record.mjs` records each **take**, `media/video/assemble.mjs`
cuts the shots out of the takes in order (rows that share a take are consecutive pieces of one
recording) and burns the caption in; `test/demo-video.test.mjs` checks the total (≤ 180 s), the
caption length (≤ 12 words) and that every file named here exists.

| id | s | take | kicker | source | caption |
|---|---|---|---|---|---|
| 01 | 5 | cover | Bergwacht · QoreChain testnet | `media/cover.png`, slow push-in (no caption: the cover carries the title) | — |
| 02 | 7 | card-problem | 01 · The problem | card `media/video/card.html` (`#problem`) | — |
| 03a | 5 | term-pay | 02 · Pay · CLI output from the testnet run | `bergwacht pay ana ben 0.03 --ref RF18539007547034 --memo "cheese order, Travel Rule demo"` → `media/captures/25-pay-rf.txt` | Ana pays Ben for cheese, with an RF invoice reference. |
| 03b | 5 | term-pay | 02 · Pay · CLI output from the testnet run | same take | Reference and Travel Rule data sealed with ML-KEM-1024 to payer, payee, auditor. |
| 03c | 4 | term-pay | 02 · Pay · CLI output from the testnet run | same take | One hybrid-signed transaction carries the sealed instruction and the L2 transfer. |
| 04a | 7 | web-public | 03 · Public view · live site | https://bergwacht.5-129-231-165.sslip.io inbox, Public view, rows #24 / #23 | The public sees only sealed blobs: 5.6 KB of ML-KEM-1024 ciphertext. |
| 04b | 9 | web-auditor | 03 · Auditor view · dashboard run locally with the auditor's key | `BERGWACHT_ROLLUP=bergwacht-1 PORT=8795 node src/server.mjs` → http://127.0.0.1:8795, Public view → Auditor view, row #23 | The auditor's own machine opens the same payment: reference, amount, memo. |
| 05a | 9 | card-fraud | 04 · Fraud drills on the live testnet · `evidence/ONCHAIN.md` | card `media/video/card.html` (`#fraud`) | — |
| 05b | 7 | term-fraud | 04 · Earlier drills · CLI output from the testnet run | `bergwacht cheat` → `media/captures/22-cheat.txt`; `media/captures/24-cheat5.txt`; `bergwacht watch` → `media/captures/23-race.txt` | Earlier drills: wrong roots, proved wrong by outside watchtowers first. |
| 05c | 7 | term-drill | 04 · Drill, batch 8 · live chain read | `evidence/atomic-drill-bergwacht-1-batch8.json`; tx 4BEAC716… → `media/video/live/drill-tx.txt` | Drill: a wrong root and our fraud proof, in one transaction. |
| 05d | 6 | term-drill | 04 · Drill, batch 8 · live chain read | same take | The chain upholds it: challenger is our watchtower, 500 QOR reward. |
| 05e | 8 | term-judge | 04 · The judge script · read-only | `node scripts/judge.mjs` → `media/video/live/judge.txt` (rows: `media/video/live/judge-rows.txt`) | Six checks against the chain; row 4 names our watchtower. |
| 05f | 7 | web-batches | 04 · Settlement batches · live site | https://bergwacht.5-129-231-165.sslip.io settlement batches (rejected roots of batches 8, 5, 2, 1) + watchtower log | Every batch re-executed by our own replay; four wrong roots rejected. |
| 06a | 6 | web-ticket | 05 · Disclosure · live /verify.html | https://bergwacht.5-129-231-165.sslip.io/verify.html → `evidence/ticket-bergwacht-1-23.json` | The ticket carries a key that opens only this payment. |
| 06b | 7 | web-ticket | 05 · Disclosure · live /verify.html | same take, the six checks and the disclosed payment | Six checks against QoreChain, in the browser: VALID. |
| 06c | 7 | web-ticket | 05 · Disclosure · live /verify.html | same take, "Flip one bit and re-check" | Flip one bit of the ticket: NOT VALID. |
| 07a | 8 | web-bundle | 06 · Proof bundle · live /verify.html | https://bergwacht.5-129-231-165.sslip.io/verify.html → `evidence/proof-bundle-bergwacht-1-batch8.json` | A portable proof of batch 8: hashed parts, root chain, re-execution. |
| 07b | 7 | web-bundle | 06 · Proof bundle · live /verify.html | same take, chain rows, then "Flip one bit and re-check" | Matched against the chain's batch record. One bit flipped: NOT VALID. |
| 07c | 7 | term-settle | 06 · Settlement · read-only, run 2 Dec 2026 | `bergwacht check-settlement bergwacht-1 0` → `media/video/live/check-settlement.txt` | The EVM contract checks the anchor with pqcVerify; a forgery reverts. |
| 08a | 9 | term-qday | 07 · Q-Day · CLI output from the testnet run | `bergwacht qday` → `media/captures/05-qday.txt` | A stolen secp256k1 key moves nothing: classical-only transactions are refused. |
| 08b | 7 | term-cosigner | 07 · Q-Day · co-signer probe, testnet | `evidence/cosigner-probe.json` → `media/video/live/cosigner.txt` | Smuggled in as a second signer, the stolen key is refused too. |
| 09a | 7 | term-escape | 08 · The watch batches too · CLI output | `bergwacht watch` → `media/captures/28-escape-live.txt` | In the escape-hatch run the watcher submitted batches 3, 4, 6, 7 — |
| 09b | 4 | web-watchlog | 08 · The watch batches too · live site | https://bergwacht.5-129-231-165.sslip.io batches 7, 6, 4, 3 (unanchored, finalized) | — all final. |
| 09c | 3 | web-watchlog | 08 · The watch batches too · live site | same take: Parties, watcher row (no caption: the row is the caption) | — |
| 10 | 7 | web-board | 09 · Network board · live site | https://bergwacht.5-129-231-165.sslip.io → Network board tab (`evidence/network-board.json`) | Our watchtower re-executes every based rollup on the testnet. |
| 11 | 7 | card-outro | Build Before Q-Day · Protocol Builders | card `media/video/card.html` (`#outro`) | — |

Total: 172 s.

## Live read-only output used above

`media/video/live/` holds what these commands printed on 2 Dec 2026 (no key, no transaction):

```
BERGWACHT_DIR=$(mktemp -d) BERGWACHT_ROLLUP=bergwacht-1 FORCE_COLOR=1 node bin/bergwacht.mjs status
… verify evidence/receipt-bergwacht-1-batch0.json
… check-ticket evidence/ticket-bergwacht-1-23.json
… check-settlement bergwacht-1 0
```

`bash media/video/capture-live.sh` runs them again.

## Rebuild the video

```
# once, outside the repo (no new dependency in package.json):
mkdir -p ~/pw && cd ~/pw && npm init -y && npm i playwright@1.65.2
export PW=~/pw/node_modules/playwright/index.mjs
# the auditor view needs the local dashboard (the owner's keys stay in ~/.config/bergwacht):
BERGWACHT_ROLLUP=bergwacht-1 PORT=8795 node src/server.mjs &
node media/video/record.mjs            # every take → media/out/video-work/*.webm (or: record.mjs term-pay web-ticket)
node media/video/assemble.mjs          # → media/out/bergwacht-demo.mp4
```

Re-recording by hand: follow the table top to bottom; each row's source says what to open or
type, and the caption is what the shot should make obvious. Captions are bottom-left, ≤ 12 words.
