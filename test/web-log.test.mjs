// The dashboard's watchtower log formatter (web/index.html, between the log-formatter markers):
// every kind the CLI logs reads as a sentence; an unknown kind is "kind · key=value", never raw JSON.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const m = html.match(/\/\* log-formatter:start \*\/([\s\S]*?)\/\* log-formatter:end \*\//);
assert.ok(m, "web/index.html has a /* log-formatter:start */ … /* log-formatter:end */ block");
const { evText } = vm.runInNewContext(`${m[1]}; ({ evText })`, {});
const text = (e) => evText(e).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
const t = "2026-12-01T20:10:36.650Z";

// One event of every kind bin/bergwacht.mjs, src/lib.mjs and the evidence scripts write to events.jsonl.
const events = {
  tx: { t, kind: "tx", what: "operator posts batch 3", hash: "00EDCAED6514C77F6C7A1967F1B93EA558E84A46557D75E184A0BBC7E5602AD8" },
  evm: { t, kind: "evm", what: "deploy BergwachtSettlement", hash: "0x707479e6a783a3f268bdc538a8bf6af2d81060ac1d19c6a9e8c8549b7d95c503", contract: "0x6feb4dbd8862cf19fae74cd4c77598631e243dea" },
  batch: { t, kind: "batch", index: 0, honest: true, posts: 10, sealed: 3, l2: 3 },
  "fraud-detected": { t, kind: "fraud-detected", index: 0, root: "9c7ed4cf4ca4c21e82eef985cd0578d655081630a39a5b226a80a3c440563f00" },
  challenge: { t, kind: "challenge", index: 5, reward: "0", by: "another watchtower" },
  "fraud-upheld": { t, kind: "fraud-upheld", rollup: "bergwacht-1", index: 1, submittedAt: 11106569, height: 11106571, hash: "3F0EBF0B127CC399A740B61927BACE09B50CFEDFDEDE2A58999A5F145B5A98C9", challenger: "qor1ua2dl0nuf3qxr5yfhr3x9ah5cdh9vw7qczvdj5" },
  coverage: { t, kind: "coverage", index: 0, sealed: 0, bare: 3, unbound: 0, toAuditor: 0 },
  "batch-status": { t, kind: "batch-status", index: 1, status: "rejected" },
  verified: { t, kind: "verified", index: 7, posts: 5, ours: 0 },
  receipt: { t, kind: "receipt", batch: 0, valid: true, forgedValid: false },
  audit: { t, kind: "audit", pairs: 3, unbound: 0, bare: 0, reconciled: 3 },
  "watch-start": { t, kind: "watch-start", watcher: "qor1ydnclwx5e88lsetuxfvku9ttejhxpys5h85h3x" },
  qday: { t, kind: "qday", qday: { attempts: [{ what: "drain Ana's wallet", verdict: "refused", reason: "hybrid signature required" }], allRefused: true, balanceUntouched: true } },
  ticket: { t, kind: "ticket", seq: 3217, by: "auditor" },
  board: { t, kind: "board", rollups: 15, batches: 378, fraud: 0 },
  "solvency-breach": { t, kind: "solvency-breach", rollup: "bergwacht-1", escrow: "6450000", liabilities: "6450002" },
  escape: { t, kind: "escape", index: 4, posts: 2, submitter: "qor1ydnclwx5e88lsetuxfvku9ttejhxpys5h85h3x", reason: "posts #19..#20 unbatched for 30 blocks (limit 30)" },
};

for (const [kind, e] of Object.entries(events)) {
  test(`log line for "${kind}" is a sentence, not JSON`, () => {
    const s = text(e);
    assert.ok(s.length > 0);
    assert.doesNotMatch(s, /[{}]|"kind"|"t":/, s);
    assert.doesNotMatch(s, new RegExp(`^${kind} · `), `known kind falls through to the generic line: ${s}`);
  });
}

test("the board and verified lines say what happened", () => {
  assert.match(text(events.board), /15 rollups/);
  assert.match(text(events.board), /378 batches/);
  assert.match(text(events.verified), /batch 7/);
  assert.match(text(events.verified), /5 posts/);
});

test("an unknown kind is compact key=value, without the timestamp", () => {
  const s = text({ t, kind: "mystery", n: 3, note: "a b", list: [1, 2], obj: { a: 1 } });
  assert.match(s, /^mystery · /);
  assert.match(s, /n=3/);
  assert.match(s, /note=a b/);
  assert.doesNotMatch(s, /[{}"]|2026-12-01/);
});

test("unknown values are escaped", () => {
  const h = evText({ kind: "x<y>", v: "<script>" });
  assert.doesNotMatch(h, /<script>|<y>/);
});

test("every field of every known kind is escaped (chain data is untrusted)", () => {
  const bad = "<i>x</i>";
  for (const [kind, ev] of Object.entries(events)) {
    if (kind === "qday") continue; // nested record, covered by its own renderer
    const poisoned = Object.fromEntries(Object.entries(ev).map(([k, v]) => [k, k === "kind" || k === "t" || typeof v === "boolean" ? v : bad]));
    assert.doesNotMatch(evText(poisoned), /<i>/, `kind ${kind} leaks raw HTML`);
  }
});
