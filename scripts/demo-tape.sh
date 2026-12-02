#!/usr/bin/env bash
# The demo video's terminal shots (#178), read-only: docs/VIDEO.md is the storyboard, this is the tape.
# No key, no transaction: BERGWACHT_DIR is an empty temp dir, so the CLI holds no account at all;
# every command is a chain read, a read of evidence/, or a capture from the testnet run.
#
#   bash scripts/demo-tape.sh              play every shot; Enter (or any key) goes to the next shot
#   bash scripts/demo-tape.sh 4 5          play shots 4 and 5 only
#   bash scripts/demo-tape.sh --dry-run    check, then print the tape without running anything
#   bash scripts/demo-tape.sh --check      refuse the tape if any command could write or send
#   bash scripts/demo-tape.sh --list       the shot list, machine-readable (test/demo-tape.test.mjs)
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
@shot 12 Batch 8: the operator publishes a state root one bit off the honest one.
$ jq '{batchIndex, honestRoot, lieRoot, messages}' evidence/atomic-drill-bergwacht-1-batch8.json
@shot 18 Same transaction: our watchtower's fraud proof upheld, the operator's 1,000 QOR bond slashed.
$ curl -s https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/4BEAC716B8C3DAF3C589EBBC52A4D582670DCC1B7655C89391706ADDE717E7DE | jq '{code: .tx_response.code, height: .tx_response.height, messages: [.tx.body.messages[]["@type"]], fraud_upheld: [.tx_response.events[] | select(.type == "rdk_fraud_upheld") | .attributes | from_entries]}'
@shot 16 Judge row 4: four wrong roots rejected on chain; batch 8 challenged by OUR watchtower.
$ node scripts/judge.mjs
@shot 14 The regulator gets one payment via a ticket: six checks against QoreChain, VALID.
$ node bin/bergwacht.mjs check-ticket evidence/ticket-bergwacht-1-23.json
@shot 16 Same ticket in the browser, straight against QoreChain. One bit flipped: NOT VALID.
@open https://bergwacht.5-129-231-165.sslip.io/verify.html?file=ticket-bergwacht-1-23.json
@shot 22 Q-Day: Ana's stolen secp256k1 key moves nothing, alone or as a co-signer.
$ sed -n 2,7p media/captures/05-qday.txt
$ curl -s https://api-testnet.qore.host/qorechain/pqc/v1/account/qor16tgtpfmgkdnwjpjzfg80wvd55l7s7m6yq9953q | jq '.account | {address, algorithm_name, key_type, possession_proven}'
$ jq '{outcome, victimBalance}' evidence/cosigner-probe.json
@shot 22 The operator went dark: our watchtower submitted batches 3, 4, 6, 7 itself. All final.
$ sed -n 4,6p media/captures/28-escape-live.txt
$ grep -E 'watch(er|tower) submits batch' evidence/ONCHAIN.md | cut -d'|' -f3
$ node bin/bergwacht.mjs status
@shot 12 Live dashboard: batch 8 rejected, every batch re-executed by our replay, inbox sealed.
@open https://bergwacht.5-129-231-165.sslip.io/
EOF

READ_ONLY=" peek status check-ticket verify check-settlement rf rollups "
PROGRAMS=" node curl jq grep head sed cut cat "

# Prints why a command is refused; prints nothing for a read-only command.
refuse() {
  local cmd=$1 rest s seg word args
  [[ $cmd =~ (--send|--grant|--write|scripts/(atomic-drill|cosigner-probe|demo-fraud)|\.config/bergwacht|BERGWACHT_DIR=) ]] &&
    { echo "forbidden: ${BASH_REMATCH[1]}"; return; }
  rest=$cmd
  while [[ $rest =~ bergwacht(\.mjs)?[[:space:]]+([a-z][a-z0-9-]*)(.*) ]]; do
    [[ $READ_ONLY == *" ${BASH_REMATCH[2]} "* ]] || { echo "write subcommand: ${BASH_REMATCH[2]}"; return; }
    rest=${BASH_REMATCH[3]}
  done
  s=$cmd # quoted arguments (jq filters, grep patterns) are data: strip them before reading the shell syntax
  while [[ $s =~ ^(.*)\'[^\']*\'(.*)$ ]]; do s=${BASH_REMATCH[1]}${BASH_REMATCH[2]}; done
  while [[ $s =~ ^(.*)\"[^\"]*\"(.*)$ ]]; do s=${BASH_REMATCH[1]}${BASH_REMATCH[2]}; done
  [[ $s =~ ([\;\&\>\<\`]|\$\() ]] && { echo "shell syntax that could write or chain: ${BASH_REMATCH[1]}"; return; }
  IFS='|' read -ra segs <<<"$s"
  for seg in "${segs[@]}"; do
    read -ra args <<<"$seg"
    word=${args[0]:-}
    [[ $PROGRAMS == *" $word "* ]] || { echo "program not on the read-only list: ${word:-<empty>}"; return; }
    case $word in
      node) [[ ${args[1]:-} == bin/bergwacht.mjs || ${args[1]:-} == scripts/judge.mjs ]] ||
              { echo "node runs only bin/bergwacht.mjs or scripts/judge.mjs: ${args[1]:-}"; return; } ;;
      sed) [[ " ${args[*]} " =~ \ -[a-zA-Z]*i ]] && { echo "sed -i writes"; return; } ;;
      curl) [[ " ${args[*]} " =~ \ (-[a-zA-Z]*[XdFTOo][^\ ]*|--(data|request|form|upload|output)[^\ ]*) ]] &&
              { echo "curl may send or write: ${BASH_REMATCH[1]}"; return; } ;;
    esac
  done
}

check() {
  local line why bad=0 n=0
  while IFS= read -r line; do
    [[ $line == '$ '* ]] || continue
    n=$((n + 1))
    why=$(refuse "${line#\$ }")
    [[ -z $why ]] || { echo "refused: ${line#\$ }  ($why)" >&2; bad=1; }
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
  --dry-run) check && list ;;
  -h|--help) sed -n '2,15p' "${BASH_SOURCE[0]}" ;;
  *) check || exit 1; play "$@" ;;
esac
