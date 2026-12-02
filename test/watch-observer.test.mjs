import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/bergwacht.mjs", import.meta.url));

function runObserver(t, { fail = false, mismatch = false, args = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bw-observer-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const mock = join(dir, "rest.mjs");
  const lib = new URL("../src/lib.mjs", import.meta.url).href;
  const rdk = import.meta.resolve("@qorechain/rdk");
  writeFileSync(mock, `
    import { RestError, bytesToHex, qledgerEmptyRoot } from ${JSON.stringify(rdk)};
    import { rest } from ${JSON.stringify(lib)};
    rest.listBatches = async () => ${mismatch} ? [{
      batchIndex: 0, submittedAt: 1, status: "submitted", inboxStart: 0, inboxEnd: 0,
      stateRoot: bytesToHex(qledgerEmptyRoot()), withdrawalsRoot: "ff".repeat(32),
    }] : [];
    rest.getBatch = async () => { throw new RestError("batch unavailable", ${fail ? 503 : 404}); };
    rest.getInbox = async () => ({ headSequence: 0 });
    rest.searchTxs = async () => [];
    rest.get = async () => ({ rollup: { deposit_pool: "0" } });
  `);
  return spawnSync(process.execPath, ["--import", mock, cli, "watch", "--observe", "--once", ...args], {
    env: { ...process.env, BERGWACHT_DIR: dir, BERGWACHT_ROLLUP: "observer-test", NO_COLOR: "1" },
    encoding: "utf8",
    timeout: 10_000,
  });
}

test("watch --observe --once works from an empty key directory", (t) => {
  const result = runObserver(t);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /observer on observer-test/);
  assert.match(result.stdout, /solvency: escrow/);
});

test("watch --observe rejects takeover before opening an account", (t) => {
  const result = runObserver(t, { args: ["--takeover", "60"] });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--observe cannot be combined with --takeover/);
});

test("watch --observe --once fails if the batch endpoint is unavailable", (t) => {
  const result = runObserver(t, { fail: true });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /sync error: batch unavailable/);
  assert.doesNotMatch(result.stdout, /solvency: escrow/);
});

test("watch --observe --once reports a withdrawals root mismatch", (t) => {
  const result = runObserver(t, { mismatch: true });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /batch 0: withdrawals root mismatch/);
  assert.doesNotMatch(result.stdout, /fraud proof/);
});

test("board --jobs rejects values outside 1–8 before touching the network", () => {
  for (const jobs of ["0", "9", "1.5"]) {
    const result = spawnSync(process.execPath, [cli, "board", "--jobs", jobs], {
      env: { ...process.env, NO_COLOR: "1" }, encoding: "utf8", timeout: 10_000,
    });
    assert.equal(result.status, 1, jobs);
    assert.match(result.stderr, /usage: --jobs <1–8>/);
  }
});
