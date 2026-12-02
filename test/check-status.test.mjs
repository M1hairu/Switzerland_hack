import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyCheck, statusExit, statusWord, watchTransport, trackTransport, queryRollupId } from "../src/check-status.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FX = path.join(ROOT, "test/fixtures/forged-186");
const res = (status) => ({ ok: status < 400, status, json: async () => ({}) });
const netErr = (code) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) });

test("valid is exit 0, a failed check without a transport failure is invalid, exit 2", () => {
  assert.equal(classifyCheck({ valid: true, transportFailed: true }), "valid");
  assert.equal(classifyCheck({ valid: false, transportFailed: false }), "invalid");
  assert.equal(classifyCheck({ valid: false }), "invalid");
  assert.equal(statusExit("valid"), 0);
  assert.equal(statusExit("invalid"), 2);
  assert.equal(statusExit("unreachable"), 3);
  assert.deepEqual(["valid", "invalid", "unreachable"].map(statusWord), ["VALID", "NOT VALID", "NOT CHECKED"]);
});

test("unreachable only when the transport failed; text in the reason never counts", () => {
  assert.equal(classifyCheck({ valid: false, transportFailed: true }), "unreachable");
  assert.equal(classifyCheck({ valid: false, reason: "layer fetch failed timeout ECONNREFUSED", transportFailed: false }), "invalid");
  assert.equal(classifyCheck({ error: new Error("fetch failed"), transportFailed: false }), "invalid");
});

test("the fetch wrapper records real transport failures only", async () => {
  for (const code of ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT"]) {
    const w = watchTransport(async () => { throw netErr(code); });
    await assert.rejects(w.fetch("http://x"));
    assert.equal(w.failures, 1, code);
  }
  const abort = watchTransport(async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); });
  await assert.rejects(abort.fetch("http://x"));
  assert.equal(abort.failures, 1);
  for (const status of [500, 503, 429]) { const w = watchTransport(async () => res(status)); await w.fetch("http://x"); assert.equal(w.failures, 1, String(status)); }
  for (const status of [200, 404]) { const w = watchTransport(async () => res(status)); await w.fetch("http://x"); assert.equal(w.failures, 0, String(status)); }
  const forged = watchTransport(async () => { throw new TypeError("fetch failed timeout"); }); // text, no cause code
  await assert.rejects(forged.fetch("http://x/fetch failed"));
  assert.equal(forged.failures, 0);
});

test("trackTransport installs the wrapper on globalThis.fetch and restores it", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = async () => { throw netErr("ENOTFOUND"); };
  const before = globalThis.fetch;
  const r = await trackTransport(async () => { await globalThis.fetch("http://x").catch(() => {}); return 1; });
  assert.equal(r.value, 1);
  assert.equal(r.transportFailed, true);
  assert.equal(globalThis.fetch, before);
  globalThis.fetch = orig;
});

const BASE = "http://node.invalid";
const NODE_INFO = "/cosmos/base/tendermint/v1beta1/node_info";

test("queryRollupId: only plain ids may enter a tx-search query", () => {
  for (const ok of ["bergwacht-1", "setoff-1", "a.b_c-2"]) assert.equal(queryRollupId(ok), true, ok);
  for (const bad of ["x' AND", "a b", 'a"b', "a\\b", "", "timeout'--", undefined, 5]) assert.equal(queryRollupId(bad), false, String(bad));
});

test("transport failure + node_info answers: our request was the problem, not the network", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = async (url) => (String(url).endsWith(NODE_INFO) ? res(200) : res(500));
  try {
    const r = await trackTransport(async () => { await globalThis.fetch(`${BASE}/cosmos/tx/v1beta1/txs?q=1`); }, { probe: `${BASE}${NODE_INFO}` });
    assert.equal(r.transportFailed, false);
  } finally { globalThis.fetch = orig; }
});

test("a node_info that answers 404 is still a node that is up", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = async (url) => (String(url).endsWith(NODE_INFO) ? res(404) : res(500));
  try {
    const r = await trackTransport(async () => { await globalThis.fetch(`${BASE}/q`); }, { probe: `${BASE}${NODE_INFO}` });
    assert.equal(r.transportFailed, false);
  } finally { globalThis.fetch = orig; }
});

test("transport failure + node_info also fails: unreachable", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = async () => { throw netErr("ENOTFOUND"); };
  try {
    const r = await trackTransport(async () => { await globalThis.fetch(`${BASE}/x`); }, { probe: `${BASE}${NODE_INFO}` });
    assert.equal(r.transportFailed, true);
    globalThis.fetch = async () => res(503);
    const r2 = await trackTransport(async () => { await globalThis.fetch(`${BASE}/x`); }, { probe: `${BASE}${NODE_INFO}` });
    assert.equal(r2.transportFailed, true);
  } finally { globalThis.fetch = orig; }
});

test("the inbox refuses a bad rollup id before any request", async () => {
  const orig = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return res(500); };
  try {
    const { entriesBetween } = await import("../src/inbox.mjs");
    await assert.rejects(entriesBetween("x' AND", 22, 24), /rollup id/);
    const { accAt } = await import("../src/inbox.mjs");
    await assert.rejects(accAt("x' AND", 3), /rollup id/);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = orig; }
});

// The CLI end to end with a fake fetch preloaded: no network, a temp BERGWACHT_DIR.
const cli = (mode, ...a) => spawnSync(process.execPath, ["--import", path.join(FX, "../fake-fetch.mjs"), path.join(ROOT, "bin/bergwacht.mjs"), ...a], {
  encoding: "utf8", timeout: 60000,
  env: { ...process.env, FAKE_FETCH: mode, BERGWACHT_DIR: mkdtempSync(path.join(os.tmpdir(), "bw186-")) },
});
const CASES = [
  ["verify", "receipt-layerId-fetch-failed.json"], ["verify", "receipt-rollupId-timeout.json"],
  ["check-ticket", "ticket-rollupId-timeout.json"], ["check-ticket", "ticket-seq-999999.json"], ["check-ticket", "ticket-rollupId-inject.json"],
];
for (const [cmd, file] of CASES) {
  test(`${file}: node answers 404 -> NOT VALID, exit 2`, () => {
    const r = cli("notfound", cmd, path.join(FX, file));
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stdout, /NOT VALID/);
  });
  test(`${file}: node down -> NOT CHECKED, exit 3 (except ids refused before any request)`, () => {
    const r = cli("down", cmd, path.join(FX, file));
    if (file === "ticket-rollupId-inject.json") { assert.equal(r.status, 2); return; }
    assert.equal(r.status, 3, r.stdout + r.stderr);
    assert.match(r.stdout, /NOT CHECKED/);
  });
}
test("ticket-rollupId-inject: node answers 500 to the query but node_info is fine -> NOT VALID, exit 2", () => {
  const r = cli("query500", "check-ticket", path.join(FX, "ticket-rollupId-inject.json"));
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /NOT VALID/);
});
test("a 5xx on a legitimate-looking id while node_info is fine is also NOT VALID", () => {
  const r = cli("query500", "check-ticket", path.join(FX, "ticket-seq-999999.json"));
  assert.equal(r.status, 2, r.stdout + r.stderr);
});
