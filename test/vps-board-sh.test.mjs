// #228: deploy/vps/board.sh must exit 0 after a good board run, publish the snapshot and restore
// the committed evidence/network-board.json in the clone. On the VPS its EXIT trap read `$app`,
// a local of main(), after main returned: `set -u` aborted it ("app: unbound variable").
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const sh = (cmd, cwd) => spawnSync("bash", ["-c", cmd], { cwd, encoding: "utf8" });

test("#228 board.sh: exit 0, snapshot published, the clone's committed board restored", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "bw-board-"));
  const app = path.join(home, "it's app"); // a quote in the path must not break the trap
  mkdirSync(path.join(app, "evidence"), { recursive: true });
  mkdirSync(path.join(app, "bin"));
  writeFileSync(path.join(app, "evidence/network-board.json"), '{"committed":true}\n');
  // stub `bergwacht board`: rewrites the snapshot in place, as the real command does
  writeFileSync(path.join(app, "bin/bergwacht.mjs"),
    'import { writeFileSync } from "node:fs";\nwriteFileSync("evidence/network-board.json", JSON.stringify({ fresh: true }) + "\\n");\n');
  assert.equal(sh("git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -qm init", app).status, 0);
  const r = spawnSync("bash", [path.join(ROOT, "deploy/vps/board.sh")], {
    encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, BERGWACHT_APP: app },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /unbound variable/);
  assert.deepEqual(JSON.parse(readFileSync(path.join(home, ".local/share/bergwacht-site/network-board.json"), "utf8")), { fresh: true });
  assert.equal(readFileSync(path.join(app, "evidence/network-board.json"), "utf8"), '{"committed":true}\n');
});
