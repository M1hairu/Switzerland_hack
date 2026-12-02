import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyCheck, statusExit, statusWord, watchTransport, trackTransport } from "../src/check-status.mjs";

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

// Forgeries whose fields spell out network words. They need the chain to answer, so skip when it does not.
import { rdk } from "../src/lib.mjs";
const live = await fetch(`${rdk.network.endpoints.rest}/cosmos/base/tendermint/v1beta1/node_info`, { signal: AbortSignal.timeout(8000) }).then((r) => r.status < 500, () => false);
const cli = (...a) => spawnSync(process.execPath, [path.join(ROOT, "bin/bergwacht.mjs"), ...a], { encoding: "utf8", timeout: 120000 });
for (const [cmd, file] of [
  ["verify", "receipt-layerId-fetch-failed.json"], ["verify", "receipt-rollupId-timeout.json"],
  ["check-ticket", "ticket-rollupId-timeout.json"], ["check-ticket", "ticket-seq-999999.json"],
]) {
  test(`forgery ${file} is NOT VALID, exit 2, never NOT CHECKED`, { skip: !live && "chain unreachable" }, () => {
    const r = cli(cmd, path.join(FX, file));
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stdout, /NOT VALID/);
    assert.doesNotMatch(r.stdout, /NOT CHECKED/);
  });
}
