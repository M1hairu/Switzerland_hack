#!/usr/bin/env node
// Fixture benchmark of keyless detection: each labelled case runs through the real observer
// (`bergwacht watch --observe --once`) with a mocked REST layer. This measures DETECTION
// CORRECTNESS on fixtures only; it says nothing about live latency (see evidence/detect-latency-*.md).
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/bergwacht.mjs", import.meta.url));

/** label: what the fixture truly is. expect: what a correct observer reports. */
export const CASES = [
  { name: "matching roots", label: "honest", expect: "match", state: "honest", wroot: "honest", inbox: "ok" },
  { name: "state-root mismatch", label: "fraud", expect: "mismatch", state: "bad", wroot: "honest", inbox: "ok" },
  { name: "withdrawals-root mismatch", label: "fraud", expect: "mismatch", state: "honest", wroot: "bad", inbox: "ok" },
  { name: "unavailable inbox data", label: "unknown", expect: "indeterminate", state: "honest", wroot: "honest", inbox: "missing" },
];

/** Classify observer output: match | mismatch | indeterminate. Anything unrecognised is indeterminate, never match. */
export function classify(stdout) {
  if (/batch 0: .*mismatch/.test(stdout)) return "mismatch";
  if (/batch 0: .*root .*matches/.test(stdout) && !/sync error/.test(stdout)) return "match";
  return "indeterminate";
}

export function runCase(c) {
  const dir = mkdtempSync(join(tmpdir(), "bw-bench-"));
  try {
    const mock = join(dir, "rest.mjs");
    const lib = new URL("../src/lib.mjs", import.meta.url).href;
    const rdk = import.meta.resolve("@qorechain/rdk");
    writeFileSync(mock, `
      import { RestError, bytesToHex, qledgerEmptyRoot, qledgerWithdrawalsRoot } from ${JSON.stringify(rdk)};
      import { rest, CHAIN } from ${JSON.stringify(lib)};
      const c = ${JSON.stringify(c)};
      const state = c.state === "honest" ? bytesToHex(qledgerEmptyRoot()) : "ee".repeat(32);
      const wroot = c.wroot === "honest" ? bytesToHex(qledgerWithdrawalsRoot(CHAIN, "bench", [])) : "ff".repeat(32);
      const end = c.inbox === "ok" ? 0 : 1;
      rest.listBatches = async () => [{ batchIndex: 0, submittedAt: 1, status: "submitted", inboxStart: 0, inboxEnd: end, stateRoot: state, withdrawalsRoot: wroot }];
      rest.getBatch = async () => { throw new RestError("not found", 404); };
      rest.getInbox = async () => ({ headSequence: end });
      rest.searchTxs = async () => [];
      rest.get = async () => ({ rollup: { deposit_pool: "0" } });
    `);
    const t0 = process.hrtime.bigint();
    const r = spawnSync(process.execPath, ["--import", mock, cli, "watch", "--observe", "--once"], {
      env: { ...process.env, BERGWACHT_DIR: dir, BERGWACHT_ROLLUP: "bench", NO_COLOR: "1" }, encoding: "utf8", timeout: 20_000,
    });
    const ms = Number((process.hrtime.bigint() - t0) / 1_000_000n);
    return { ...c, got: classify(r.stdout ?? ""), ms };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function runBench(cases = CASES) {
  const rows = cases.map(runCase);
  return {
    kind: "fixture",
    rows,
    // miss: fraud fixture reported as match. false alarm: honest fixture reported as mismatch.
    // indeterminate: reported separately, never counted as a match.
    misses: rows.filter((r) => r.label === "fraud" && r.got === "match").length,
    falseAlarms: rows.filter((r) => r.label === "honest" && r.got === "mismatch").length,
    indeterminate: rows.filter((r) => r.got === "indeterminate").length,
    wrong: rows.filter((r) => r.got !== r.expect).length,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = runBench();
  console.log(JSON.stringify(out, null, 2));
  process.exitCode = out.wrong ? 1 : 0;
}
