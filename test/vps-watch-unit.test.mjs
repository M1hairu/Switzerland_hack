// #235: the armed watchtower runs on the VPS as a systemd user service. Its key directory is its
// own (never the dashboard's empty one, which public mode guards), it follows bergwacht-1 with the
// escape hatch, and update.sh restarts it on a code change only when it is enabled.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const env = (unit) => Object.fromEntries([...unit.matchAll(/^Environment=(.+)$/gm)].flatMap((m) => m[1].trim().split(/\s+/).map((kv) => kv.split("="))));

test("#235 bergwacht-watch.service: armed watcher on bergwacht-1, own key dir, bounded memory, restarts", () => {
  const unit = read("deploy/vps/bergwacht-watch.service");
  const e = env(unit);
  assert.equal(e.BERGWACHT_ROLLUP, "bergwacht-1");
  assert.ok(e.BERGWACHT_DIR, "key dir set explicitly");
  assert.notEqual(e.BERGWACHT_DIR, env(read("deploy/vps/bergwacht-dashboard.service")).BERGWACHT_DIR, "not the dashboard's keyless dir");
  assert.equal(e.BERGWACHT_PUBLIC, undefined);
  assert.match(unit, /^ExecStart=\/usr\/bin\/node bin\/bergwacht\.mjs watch --subscribe --takeover \d+/m);
  assert.match(unit, /^Restart=always$/m);
  assert.match(unit, /^MemoryMax=\d+M$/m);
  assert.match(unit, /^WantedBy=default\.target$/m);
});

test("#235 update.sh restarts the watcher on a code change, only when it is enabled", () => {
  const sh = read("deploy/vps/update.sh");
  assert.match(sh, /is-enabled --quiet bergwacht-watch\.service[^\n]*restart bergwacht-watch\.service/);
});
