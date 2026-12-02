import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyCheck, statusExit, statusWord } from "../src/check-status.mjs";

test("a passing check is valid, exit 0", () => {
  assert.equal(classifyCheck({ valid: true }), "valid");
  assert.equal(statusExit("valid"), 0);
  assert.match(statusWord("valid"), /^VALID$/);
});

test("a completed check that disagrees is invalid, exit 2", () => {
  for (const reason of [
    "no anchor on chain matches this receipt — it is fabricated or superseded",
    "the chain's batch does not carry the receipt's state root",
    'rollup "x" not found on chain: REST GET /rollups/x failed: 404 Not Found',
  ]) assert.equal(classifyCheck({ valid: false, reason }), "invalid", reason);
  assert.equal(classifyCheck({ valid: false }), "invalid");
  assert.equal(statusExit("invalid"), 2);
  assert.equal(statusWord("invalid"), "NOT VALID");
});

test("network, timeout, DNS and fetch failures are unreachable, exit 3", () => {
  const reasons = [
    'rollup "x" not found on chain: fetch failed',
    "could not read anchors for layer \"l\": getaddrinfo ENOTFOUND api.example",
    "batch 0 not found on chain: connect ECONNREFUSED 1.2.3.4:443",
    "could not read anchors: The operation was aborted due to timeout",
    "x: read ETIMEDOUT", "x: ECONNRESET", "x: EAI_AGAIN", "x: socket hang up",
    "REST GET /a failed: 503 Service Unavailable", "REST GET /a failed: 429 Too Many Requests",
  ];
  for (const reason of reasons) assert.equal(classifyCheck({ valid: false, reason }), "unreachable", reason);
  assert.equal(statusExit("unreachable"), 3);
  assert.equal(statusWord("unreachable"), "NOT CHECKED");
});

test("a thrown error is classified the same way, including error.cause", () => {
  const fetchFailed = Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
  assert.equal(classifyCheck({ error: fetchFailed }), "unreachable");
  assert.equal(classifyCheck({ error: Object.assign(new Error("boom"), { cause: Object.assign(new Error("x"), { code: "ENOTFOUND" }) }) }), "unreachable");
  assert.equal(classifyCheck({ error: Object.assign(new Error("x"), { name: "TimeoutError" }) }), "unreachable");
  assert.equal(classifyCheck({ error: new Error("inbox accumulator mismatch") }), "invalid");
});

test("valid wins over any stray text", () => {
  assert.equal(classifyCheck({ valid: true, reason: "fetch failed" }), "valid");
});
