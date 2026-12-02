# Bergwacht demo video: storyboard

One story, one take, 3 minutes or less. Ana pays Ben for cheese with a sealed RF reference and
Travel Rule data → the public sees ciphertext, the auditor sees the payment → in a testnet drill
we, as operator, post a wrong root and our watchtower proves it wrong in the same transaction →
the regulator gets one payment by ticket, checked in a browser → a stolen secp256k1 key moves
nothing → in the escape-hatch run the watcher account submits batches while the operator is idle.
Batch 8 is our own staged drill (operator and watchtower are both ours; one `MsgExec` carries the
wrong root, the `MsgChallengeBatch` follows in the same tx), so every caption about it says
"drill" on screen.

Every terminal shot is read-only: a chain read, a read of `evidence/`, or a capture printed by the
testnet run (`media/captures/`, used where the live command needs a key or sends a transaction).
`scripts/demo-tape.sh` plays them in this order with clean prompts, an empty temp `BERGWACHT_DIR`
(no key, no account) and a pause between shots. The tape runs only command lines that are, byte
for byte, on its reviewed list (`bash scripts/demo-tape.sh --allowed`); `test/demo-tape.test.mjs`
pins that list, refuses injected write and key-reading commands, and checks that this file and the
tape are the same shot list with a total of 180 s or less.

## Recording

```sh
bash scripts/demo-tape.sh --dry-run   # check: read-only, prints the tape, runs nothing
bash scripts/demo-tape.sh             # terminal shots; any key moves to the next shot
bash scripts/demo-tape.sh 5 6         # re-take shots 5 and 6 only
```

- Terminal: dark theme, about 140 columns, font large enough to read a 64-character hex root.
- Browser shots 8 and 11: open both URLs a minute before recording. The dashboard's first load
  after a quiet spell can take ~20 s and briefly shows an empty overview.
- Captions are burned in afterwards, bottom-left (`CAPTIONS=1` prints them dim in the terminal as
  a cue). Each caption's claim is backed by the evidence line under it.
- Commands need Node 22+, `curl` and `jq`, and reach `api-testnet.qore.host` (shots 2, 5, 6, 7, 9, 10).
- Running a command by hand outside the tape: set `export BERGWACHT_DIR=$(mktemp -d) BERGWACHT_ROLLUP=bergwacht-1`
  first, as the tape does; without the rollup id an empty key directory prints "no rollup yet".

## 1 · Ana pays Ben for cheese · 14 s

Caption: Ana pays Ben 0.03 QOR for cheese: RF reference and Travel Rule sealed with ML-KEM-1024.
Evidence: `evidence/ONCHAIN.md` row 2026-12-01 21:57 (tx F9CAF0162F…, the sealed RF and Travel Rule line); output of the command, the testnet run's capture `media/captures/25-pay-rf.txt` (a pay sends a transaction, so it is not re-run).

```sh
head -2 media/captures/25-pay-rf.txt
```

## 2 · What the public sees · 14 s

Caption: Public view of post #23: 5,685 bytes of ML-KEM-1024 ciphertext; no reference, no names.
Evidence: output of the command (live inbox read): `# 23  sealed instruction  5685 B, ML-KEM-1024 to 3 keys`, then the L2 transfer it is bound to.

```sh
node bin/bergwacht.mjs peek | grep -E '# (23|24) '
```

## 3 · What the auditor sees · 12 s

Caption: The auditor's key opens the same post: RF reference checked, Travel Rule, reconciled.
Evidence: output of the command, the capture `media/captures/26-audit-rf.txt` of `bergwacht audit` (it needs the auditor's ML-KEM key, so it is not re-run): `# 23 … RF18539007547034 RF✓ … TR Ana Alpenrose → Ben's Fromagerie GmbH  reconciled`; the same reference in the ISO 20022 export `evidence/camt054-bergwacht-1.xml`.

```sh
grep -E 'auditor|# 23|sealed payments' media/captures/26-audit-rf.txt
```

## 4 · Drill: a wrong root · 12 s

Caption: Drill, batch 8: we, as operator, publish a root one bit off the honest one.
Evidence: `evidence/atomic-drill-bergwacht-1-batch8.json` (`honestRoot` …849b, `lieRoot` …849a, `messages`); `evidence/ONCHAIN.md` row 2026-12-02 09:53 (#217 drill).

```sh
jq '{batchIndex, honestRoot, lieRoot, messages}' evidence/atomic-drill-bergwacht-1-batch8.json
```

## 5 · Proved wrong in the same transaction · 18 s

Caption: Same tx: the fraud proof is upheld, the 1,000 QOR bond is slashed (testnet drill).
Evidence: output of the command (live read of tx 4BEAC716B8…: code 0, `MsgExec` + `MsgChallengeBatch`, `rdk_fraud_upheld` with challenger qor1ydnc…h3x = our watchtower, slashed 1000000000uqor); the same event in `evidence/atomic-drill-bergwacht-1-batch8.json` (`fraudUpheld`) and `evidence/ONCHAIN.md` row 2026-12-02 09:53.

```sh
curl -s https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/4BEAC716B8C3DAF3C589EBBC52A4D582670DCC1B7655C89391706ADDE717E7DE | jq '{code: .tx_response.code, height: .tx_response.height, messages: [.tx.body.messages[]["@type"]], fraud_upheld: [.tx_response.events[] | select(.type == "rdk_fraud_upheld") | .attributes | from_entries]}'
```

## 6 · The judge's view · 16 s

Caption: Judge row 4: four wrong roots from our drills rejected; batch 8 challenged by OUR watchtower.
Evidence: output of the command: `PASS 4. Watchtower … 4 rejection(s) upheld on chain: batch 1 …; batch 2 …; batch 5 …; batch 8 … challenge tx 4BEAC716B8… (OUR watchtower)`, and `chain: 7 PASS, 0 skipped (offline), 0 FAIL`. All four wrong roots are our drills: batches 1, 2 and 5 were published with `bergwacht cheat` (`evidence/ONCHAIN.md` rows 2026-12-01 20:17, 20:57, 21:44), batch 8 in the #217 drill.

```sh
node scripts/judge.mjs
```

## 7 · The regulator gets one payment · 14 s

Caption: The regulator gets one payment via a ticket: six checks against QoreChain, VALID.
Evidence: output of the command: `ticket for bergwacht-1 post #23: VALID`, six ✓, `disclosed: RF18539007547034 · ana → ben · 0.03 QOR`, `every other payment stays sealed`; the ticket is `evidence/ticket-bergwacht-1-23.json`.

```sh
node bin/bergwacht.mjs check-ticket evidence/ticket-bergwacht-1-23.json
```

## 8 · The same ticket in a browser · 16 s

Caption: Same ticket in the browser, straight against QoreChain. One bit flipped: NOT VALID.
Evidence: output of the page's checks (run 2 Dec 2026): six VALID rows and the disclosed RF18539007547034; after "Flip one bit and re-check": `NOT VALID`, "one bit of contentKey flipped", "why: does not decrypt". Same ticket `evidence/ticket-bergwacht-1-23.json` as shot 7.
URL: https://bergwacht.nedovost.org/verify.html?file=ticket-bergwacht-1-23.json

Wait for the large blue VALID card (~2 s), let the six checks tick in, then click **Flip one bit and re-check**: the card turns pink NOT VALID and the failed check is outlined.

## 9 · Q-Day: a stolen secp256k1 key · 22 s

Caption: Q-Day: Ana's stolen secp256k1 key moves nothing, alone or as a co-signer.
Evidence: `evidence/ONCHAIN.md` Q-Day rows 2026-12-01 19:43 and 20:09 (refused, balance untouched, no tx hash because the chain refused it); `evidence/cosigner-probe.json` (Ana's classical key as co-signer: `accepted: false`, code 21 codespace pqc, balance before = after); output of the account read: Ana's account holds a hybrid `dilithium5` (ML-DSA-87) key with possession proven; capture `media/captures/05-qday.txt`.

```sh
sed -n 2,7p media/captures/05-qday.txt
curl -s https://api-testnet.qore.host/qorechain/pqc/v1/account/qor16tgtpfmgkdnwjpjzfg80wvd55l7s7m6yq9953q | jq '.account | {address, algorithm_name, key_type, possession_proven}'
jq '{outcome, victimBalance}' evidence/cosigner-probe.json
```

## 10 · The escape-hatch run · 22 s

Caption: In the escape-hatch run the watcher account submitted batches 3, 4, 6, 7. All final.
Evidence: `evidence/ONCHAIN.md` rows 2026-12-01 21:38 (batch 3, submitted by hand by the watcher account), 21:40 (batch 4), 22:03 (batch 6), 22:19 (batch 7); capture `media/captures/28-escape-live.txt` (posts #23..#24 unbatched for 265 blocks, limit 60: the watchtower loop batches batch 6 instead of the operator); output of `status`: batches 3, 4, 6, 7 `finalized … ✓ re-executed`.

```sh
sed -n 4,6p media/captures/28-escape-live.txt
grep -E 'watch(er|tower) submits batch' evidence/ONCHAIN.md | cut -d'|' -f3
node bin/bergwacht.mjs status
```

## 11 · The live dashboard · 12 s

Caption: Live dashboard: drill batch 8 rejected, every batch re-executed by our replay, inbox sealed.
Evidence: output of the page (2 Dec 2026, #315 layout): the watch-tower drawing, one ring per batch, callouts "15 · batches final · all re-executed" and "4 · wrong roots rejected on chain"; in Settlement batches, row `8 REJECTED — our replay agrees 4bf6288243…1923849a` under `8 FINAL ✓ re-executed anchored …1923849b`; the same batches in the output of `status` (shot 10).
URL: https://bergwacht.nedovost.org/

Timed to the voiceover (2:45–2:57):
- 2:45–2:51 "every batch re-executed by our replay": page top, hold on the turning tower and the blue callout "15 batches final".
- 2:51–2:54 "and the drill batch rejected": hold on the pink callout "4 · wrong roots rejected on chain" by the pink rings.
- 2:54–2:57 "code and evidence on GitHub": scroll slowly to Settlement batches, batch 8's two rows (pink REJECTED, blue FINAL).

Total: 172 s.

## Notes

- Live reads (shots 2, 5, 6, 7, 9, 10, 11) show what the chain says on the day of recording. The
  rollup keeps running, so counts in `status` and the dashboard can grow; batches 1–8 and their
  verdicts do not change.
- Shots 1, 3, 9 and 10 show captures because the live command needs a key or sends a
  transaction (`pay`, `audit`, `qday`, `watch`); the tape never runs them.
- `media/video/SHOTS.md` is the earlier draft video's shot list (#154); this storyboard replaces
  its story order for the final take and adds batch 8 (#217).
