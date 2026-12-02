# Public site on the VPS

https://bergwacht.5-129-231-165.sslip.io — the dashboard (`src/server.mjs`) in public mode: live
batches with watchtower verdicts, the sealed inbox in public view, the network board, and the
same-origin read-only proxy `/rpc/rest/…`, `/rpc/tm/…`, `/rpc/evm` for the browser verifier.

No key in the dashboard's directory: its `BERGWACHT_DIR` is empty; with `BERGWACHT_PUBLIC=1` the server
refuses to start if any role file is in it, answers `403` to `/api/inbox?view=auditor`, and binds
127.0.0.1 only: Caddy is the one way in. The armed watchtower (#235) is the one process on this
host with a key: the testnet watcher key only, in its own directory (THREAT_MODEL T20).

| What | Where |
|---|---|
| deploy clone | `~/apps/bergwacht` (reset to `origin/<branch>` by the update timer; no local edits) |
| branch it follows | `~/.config/bergwacht-site/branch`, one line; no file, or that branch deleted on origin → `main` |
| dashboard | `bergwacht-dashboard.service`, `127.0.0.1:8787` |
| deploy | `bergwacht-update.timer` every 5 min → `update.sh`: fetch, reset, `npm ci --omit=dev` only when `package-lock.json` changed, refresh units, restart |
| network board | `bergwacht-board.timer` at :07 and :37 → `board.sh`: `node bin/bergwacht.mjs board` (~9 min), copy `evidence/network-board.json` to `~/.local/share/bergwacht-site/network-board.json` (`$BERGWACHT_BOARD_FILE`), restore the committed file |
| lock | `~/.local/share/bergwacht-site/deploy.lock`, shared by both: board runs never overlap and the code never changes under one |
| armed watchtower | `bergwacht-watch.service` (#235): `watch --subscribe --takeover 60` on bergwacht-1 as the watcher; key dir `~/.config/bergwacht-watch` (700; `watcher.json`, `state.json`, 600); enabled by hand, restarted by `update.sh` on a code change; needs `loginctl enable-linger takopi` |
| key-less dirs | `~/.local/share/bergwacht-site/{dash,board}` (replay snapshots and the event log only) |
| Caddy | `~/etc/bergwacht.caddy`, one `import` line in `~/etc/Caddyfile` |

Until the first board run the dashboard shows the committed `evidence/network-board.json`.

## Install (once, as the `takopi` user, no sudo)

```bash
git clone https://github.com/M1hairu/Switzerland_hack ~/apps/bergwacht
mkdir -p ~/.config/bergwacht-site ~/.local/share/bergwacht-site/{dash,board}
# echo worktree-149-live-site > ~/.config/bergwacht-site/branch   # only to preview a branch
cd ~/apps/bergwacht && git checkout --quiet "origin/$(cat ~/.config/bergwacht-site/branch 2>/dev/null || echo main)"
npm ci --omit=dev --no-audit --no-fund
install -m 644 deploy/vps/*.service deploy/vps/*.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now bergwacht-dashboard.service bergwacht-update.timer bergwacht-board.timer
systemctl --user start bergwacht-board.service        # first board now (~9 min)
# armed watchtower (#235): only the testnet watcher key, copied from the operator's machine
install -d -m 700 ~/.config/bergwacht-watch            # then scp watcher.json state.json into it, chmod 600
loginctl enable-linger takopi                          # user services keep running with no login
systemctl --user enable --now bergwacht-watch.service  # stop the watcher anywhere else first: one key, one process

cp ~/etc/Caddyfile ~/etc/Caddyfile.bak-bergwacht
cp deploy/vps/bergwacht.caddy ~/etc/bergwacht.caddy
printf '\n# bergwacht.5-129-231-165.sslip.io (M1hairu/Switzerland_hack)\nimport /home/takopi/etc/bergwacht.caddy\n' >> ~/etc/Caddyfile
~/bin/caddy validate --config ~/etc/Caddyfile --adapter caddyfile && ~/bin/caddy reload --config ~/etc/Caddyfile --adapter caddyfile
```

## Check

```bash
curl -s https://bergwacht.5-129-231-165.sslip.io/api/overview | head -c 300
curl -s -o /dev/null -w '%{http_code}\n' 'https://bergwacht.5-129-231-165.sslip.io/api/inbox?view=auditor'   # 403
journalctl --user -u bergwacht-update -u bergwacht-board -n 50
journalctl --user -u bergwacht-watch -n 20                 # "watchtower qor1ydncl… on bergwacht-1", events: subscribed
```

The watch service resumes from `~/.config/bergwacht-watch/replay-bergwacht-1.json`.
Keep that directory when restarting the unit. The journal and
`~/.config/bergwacht-watch/events.jsonl` report batch delay, root mismatch and reserve deficit.
The unit sets the delay limit to 60 blocks with `--takeover 60`.

## Availability soak (24 h / 7 d, #292)

Since #292 both `watch` and `watch --observe` append one `{kind:"poll", ok, observedHead, consumed}` line
to `events.jsonl` per poll (`observedHead` = inbox sequence the chain has consumed, `consumed` = what our
verified replay reached). `bergwacht uptime [events.jsonl] [--max-gap 30]` reads it offline and reports
healthy / quiet-inbox / stale-replay / RPC-outage / down time, the longest gap and each time to recover.
Stale replay (chain head moved, ours did not) is told apart from a quiet inbox (neither moved).

```bash
# on the host, after update.sh has deployed this version and the unit was restarted once (resumes from replay-*.json):
cd ~/bergwacht && BERGWACHT_DIR=~/.config/bergwacht-watch node bin/bergwacht.mjs uptime        # any time
# 24 h soak: note the start; run the command 24 h later; commit the output as evidence/uptime-<date>.txt
# 7 d soak: same after 7 d. Do one planned restart (systemctl --user restart bergwacht-watch) and one
# `kill -9` somewhere in the window; the report must show them as "down" incidents with their recovery time.
```

Only the time since the first `poll` line counts; the report states its own span. Do not claim 24 h or 7 d
before the span says so. A silence longer than `--max-gap` seconds (default 30, six polls at the unit's 5 s) is down.

Remove: `systemctl --user disable --now bergwacht-watch.service bergwacht-dashboard.service bergwacht-update.timer bergwacht-board.timer`, `rm -r ~/.config/bergwacht-watch`,
delete the `import` line, `caddy reload`.
