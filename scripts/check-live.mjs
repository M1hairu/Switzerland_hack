// Live, read-only check of verify / check-ticket against the real chain (needs network; not part of npm test).
//   real receipt / ticket -> VALID 0; tampered and forged files -> NOT VALID 2.
// Offline, every row must give NOT CHECKED 3 (e.g. `unshare -rn npm run check:live`), except a row refused
// before any request. Online, NOT CHECKED fails the row (#202): the chain is probed once up front.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { liveRowOk, nodeAnswers } from "../src/check-status.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FX = path.join(ROOT, "test/fixtures/forged-186");
const tmp = mkdtempSync(path.join(os.tmpdir(), "bw-live-"));
const R = path.join(ROOT, "evidence/receipt-bergwacht-1-batch0.json");
const T = path.join(ROOT, "evidence/ticket-bergwacht-1-23.json");
const rj = JSON.parse(readFileSync(R, "utf8")); rj.stateRoot = (rj.stateRoot[0] === "0" ? "1" : "0") + rj.stateRoot.slice(1);
const tj = JSON.parse(readFileSync(T, "utf8")); tj.postSha256 = (tj.postSha256[0] === "0" ? "1" : "0") + tj.postSha256.slice(1);
writeFileSync(path.join(tmp, "r-bad.json"), JSON.stringify(rj));
writeFileSync(path.join(tmp, "t-bad.json"), JSON.stringify(tj));

const rows = [
  ["verify", R, 0], ["verify", path.join(tmp, "r-bad.json"), 2],
  ["check-ticket", T, 0], ["check-ticket", path.join(tmp, "t-bad.json"), 2],
  ...["receipt-layerId-fetch-failed", "receipt-rollupId-timeout"].map((f) => ["verify", path.join(FX, `${f}.json`), 2]),
  ...["ticket-rollupId-timeout", "ticket-seq-999999"].map((f) => ["check-ticket", path.join(FX, `${f}.json`), 2]),
  ["check-ticket", path.join(FX, "ticket-rollupId-inject.json"), 2, 2], // refused before any request: 2 even offline
];
const REST = process.env.BERGWACHT_REST || "https://api-testnet.qore.host";
const chainUp = await nodeAnswers(`${REST}/cosmos/base/tendermint/v1beta1/node_info`);
console.log(`chain ${chainUp ? "reachable: every row must give its exact exit" : "NOT reachable: every row must give NOT CHECKED (3)"}`);
let bad = 0;
for (const [cmd, file, want, offline] of rows) {
  const r = spawnSync(process.execPath, [path.join(ROOT, "bin/bergwacht.mjs"), cmd, file], { encoding: "utf8", timeout: 180000, env: { ...process.env, BERGWACHT_DIR: tmp } });
  const first = r.stdout.split("\n").find((l) => /VALID|NOT CHECKED/.test(l)) ?? r.stderr.split("\n")[0];
  const ok = liveRowOk({ status: r.status, want, chainUp, offline });
  if (!ok) bad++;
  console.log(`${ok ? "ok " : "BAD"} exit ${r.status} (want ${chainUp ? want : (offline ?? 3)})  ${cmd} ${path.relative(ROOT, file)}  ${first.trim()}`);
}
process.exit(bad ? 1 : 0);
