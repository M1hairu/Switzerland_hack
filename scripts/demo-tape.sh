#!/usr/bin/env bash
# The demo video's terminal shots (#178), read-only: docs/VIDEO.md is the storyboard, this is the tape.
# No key, no transaction: BERGWACHT_DIR is an empty temp dir, so the CLI holds no account at all;
# every command is a chain read, a read of evidence/, or a capture from the testnet run.
#
#   bash scripts/demo-tape.sh              play every shot; Enter (or any key) goes to the next shot
#   bash scripts/demo-tape.sh 4 5          play shots 4 and 5 only
#   bash scripts/demo-tape.sh --dry-run    check, then print the tape without running anything
#   bash scripts/demo-tape.sh --check      refuse any tape line that is not on the reviewed list, byte for byte
#   bash scripts/demo-tape.sh --list       the shot list, machine-readable (test/demo-tape.test.mjs)
#   bash scripts/demo-tape.sh --allowed    the reviewed command lines
#
#   PAUSE=6     sleep 6 s between shots instead of waiting for a key
#   OPEN=1      open the URL shots with xdg-open
#   CAPTIONS=1  print each shot's caption (dim) above its commands
set -uo pipefail

here=${BASH_SOURCE[0]}
[[ $here == */* ]] && cd "${here%/*}/.." || cd ..

# @shot <seconds> <caption>   starts a shot (same seconds and caption as docs/VIDEO.md)
# $ <command>                 a read-only command, shown and run as written
# @open <url>                 a browser shot: open the URL
read -r -d '' TAPE <<'EOF' || true
@shot 14 Ana pays Ben 0.03 QOR for cheese: RF reference and Travel Rule sealed with ML-KEM-1024.
$ head -2 media/captures/25-pay-rf.txt
@shot 14 Public view of post #23: 5,685 bytes of ML-KEM-1024 ciphertext; no reference, no names.
$ node bin/bergwacht.mjs peek | grep -E '# (23|24) '
@shot 12 The auditor's key opens the same post: RF reference checked, Travel Rule, reconciled.
$ grep -E 'auditor|# 23|sealed payments' media/captures/26-audit-rf.txt
@shot 12 Drill, batch 8: we, as operator, publish a root one bit off the honest one.
$ jq '{batchIndex, honestRoot, lieRoot, messages}' evidence/atomic-drill-bergwacht-1-batch8.json
@shot 18 Same tx: the fraud proof is upheld, the 1,000 QOR bond is slashed (testnet drill).
$ curl -s https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/4BEAC716B8C3DAF3C589EBBC52A4D582670DCC1B7655C89391706ADDE717E7DE | jq '{code: .tx_response.code, height: .tx_response.height, messages: [.tx.body.messages[]["@type"]], fraud_upheld: [.tx_response.events[] | select(.type == "rdk_fraud_upheld") | .attributes | from_entries]}'
@shot 16 Judge row 4: four wrong roots from our drills rejected; batch 8 challenged by OUR watchtower.
$ node scripts/judge.mjs
@shot 14 The regulator gets one payment via a ticket: six checks against QoreChain, VALID.
$ node bin/bergwacht.mjs check-ticket evidence/ticket-bergwacht-1-23.json
@shot 16 Same ticket in the browser, straight against QoreChain. One bit flipped: NOT VALID.
@open https://bergwacht.5-129-231-165.sslip.io/verify.html?file=ticket-bergwacht-1-23.json
@shot 22 Q-Day: Ana's stolen secp256k1 key moves nothing, alone or as a co-signer.
$ sed -n 2,7p media/captures/05-qday.txt
$ curl -s https://api-testnet.qore.host/qorechain/pqc/v1/account/qor16tgtpfmgkdnwjpjzfg80wvd55l7s7m6yq9953q | jq '.account | {address, algorithm_name, key_type, possession_proven}'
$ jq '{outcome, victimBalance}' evidence/cosigner-probe.json
@shot 22 In the escape-hatch run the watcher account submitted batches 3, 4, 6, 7. All final.
$ sed -n 4,6p media/captures/28-escape-live.txt
$ grep -E 'watch(er|tower) submits batch' evidence/ONCHAIN.md | cut -d'|' -f3
$ node bin/bergwacht.mjs status
@shot 12 Live dashboard: drill batch 8 rejected, every batch re-executed by our replay, inbox sealed.
@open https://bergwacht.5-129-231-165.sslip.io/
EOF

# The only command lines the tape may run, byte for byte. Each was reviewed as read-only (a chain read,
# a read of evidence/ or of a capture); test/demo-tape.test.mjs pins this list. --check refuses any
# tape line that is not exactly one of these: no parsing, so no flag, glob or quoting trick gets past.
mapfile -t ALLOWED <<'EOF'
head -2 media/captures/25-pay-rf.txt
node bin/bergwacht.mjs peek | grep -E '# (23|24) '
grep -E 'auditor|# 23|sealed payments' media/captures/26-audit-rf.txt
jq '{batchIndex, honestRoot, lieRoot, messages}' evidence/atomic-drill-bergwacht-1-batch8.json
curl -s https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/4BEAC716B8C3DAF3C589EBBC52A4D582670DCC1B7655C89391706ADDE717E7DE | jq '{code: .tx_response.code, height: .tx_response.height, messages: [.tx.body.messages[]["@type"]], fraud_upheld: [.tx_response.events[] | select(.type == "rdk_fraud_upheld") | .attributes | from_entries]}'
node scripts/judge.mjs
node bin/bergwacht.mjs check-ticket evidence/ticket-bergwacht-1-23.json
sed -n 2,7p media/captures/05-qday.txt
curl -s https://api-testnet.qore.host/qorechain/pqc/v1/account/qor16tgtpfmgkdnwjpjzfg80wvd55l7s7m6yq9953q | jq '.account | {address, algorithm_name, key_type, possession_proven}'
jq '{outcome, victimBalance}' evidence/cosigner-probe.json
sed -n 4,6p media/captures/28-escape-live.txt
grep -E 'watch(er|tower) submits batch' evidence/ONCHAIN.md | cut -d'|' -f3
node bin/bergwacht.mjs status
EOF

allowed() {
  local a
  for a in "${ALLOWED[@]}"; do [[ $1 == "$a" ]] && return 0; done
  return 1
}

check() {
  local line bad=0 n=0
  while IFS= read -r line; do
    [[ $line == '$ '* ]] || continue
    n=$((n + 1))
    allowed "${line#\$ }" || { echo "refused: not on the reviewed list, byte for byte: ${line#\$ }" >&2; bad=1; }
  done <<<"$TAPE"
  ((n > 0)) || { echo "refused: the tape has no command" >&2; bad=1; }
  return $bad
}

list() {
  local line n=0 secs
  while IFS= read -r line; do
    case $line in
      '@shot '*) n=$((n + 1)); secs=${line#@shot }; printf 'shot %d\t%s s\t%s\n' "$n" "${secs%% *}" "${secs#* }" ;;
      '@open '*) echo "open ${line#@open }" ;;
      '$ '*) echo "$line" ;;
    esac
  done <<<"$TAPE"
}

pause() {
  if [[ -n ${PAUSE:-} ]]; then sleep "$PAUSE"; else read -rsn1 </dev/tty || true; fi
}

play() {
  local line n=0 secs want=" $* " cmd url on=0
  export BERGWACHT_DIR=$(mktemp -d "${TMPDIR:-/tmp}/bergwacht-tape.XXXXXX") BERGWACHT_ROLLUP=bergwacht-1
  export FORCE_COLOR=${FORCE_COLOR-1}
  trap 'rm -rf "$BERGWACHT_DIR"' EXIT
  while IFS= read -r line; do
    case $line in
      '@shot '*)
        n=$((n + 1)); secs=${line#@shot }
        ((on)) && pause
        on=0; [[ $want == "  " || $want == *" $n "* ]] && on=1
        ((on)) || continue
        printf '\033[2J\033[H'
        [[ -n ${CAPTIONS:-} ]] && printf '\033[2m%s\033[0m\n\n' "${secs#* }" ;;
      '$ '*)
        ((on)) || continue
        cmd=${line#\$ }
        allowed "$cmd" || { echo "refused: $cmd" >&2; exit 1; }
        printf '\033[1;32m$\033[0m \033[1m%s\033[0m\n' "$cmd"
        bash -c "set -o pipefail; $cmd" </dev/null || printf '\033[31m(exit %d)\033[0m\n' "$?"
        echo ;;
      '@open '*)
        ((on)) || continue
        url=${line#@open }
        printf '\033[2m# browser: %s\033[0m\n' "$url"
        if [[ -n ${OPEN:-} ]]; then xdg-open "$url" >/dev/null 2>&1 & fi ;;
    esac
  done <<<"$TAPE"
  ((on)) && pause
  return 0
}

case ${1:-} in
  --check) check ;;
  --list) list ;;
  --allowed) printf '%s\n' "${ALLOWED[@]}" ;;
  --dry-run) check && list ;;
  -h|--help) sed -n '2,16p' "${BASH_SOURCE[0]}" ;;
  *) check || exit 1; play "$@" ;;
esac
