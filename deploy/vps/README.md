# Public site on the VPS

https://bergwacht.5-129-231-165.sslip.io — the dashboard (`src/server.mjs`) in public mode: live
batches with watchtower verdicts, the sealed inbox in public view, the network board, and the
same-origin read-only proxy `/rpc/rest/…`, `/rpc/tm/…`, `/rpc/evm` for the browser verifier.

No keys on this host. `BERGWACHT_DIR` is an empty directory; with `BERGWACHT_PUBLIC=1` the server
refuses to start if any role file is in it, answers `403` to `/api/inbox?view=auditor`, and binds
127.0.0.1 only: Caddy is the one way in.

| What | Where |
|---|---|
| deploy clone | `~/apps/bergwacht` (reset to `origin/<branch>` by the update timer; no local edits) |
| branch it follows | `~/.config/bergwacht-site/branch`, one line; no file, or that branch deleted on origin → `main` |
| dashboard | `bergwacht-dashboard.service`, `127.0.0.1:8787` |
| deploy | `bergwacht-update.timer` every 5 min → `update.sh`: fetch, reset, `npm ci --omit=dev` only when `package-lock.json` changed, refresh units, restart |
| network board | `bergwacht-board.timer` at :07 and :37 → `board.sh`: `node bin/bergwacht.mjs board` (~9 min), copy `evidence/network-board.json` to `~/.local/share/bergwacht-site/network-board.json` (`$BERGWACHT_BOARD_FILE`), restore the committed file |
| lock | `~/.local/share/bergwacht-site/deploy.lock`, shared by both: board runs never overlap and the code never changes under one |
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
```

Remove: `systemctl --user disable --now bergwacht-dashboard.service bergwacht-update.timer bergwacht-board.timer`,
delete the `import` line, `caddy reload`.
