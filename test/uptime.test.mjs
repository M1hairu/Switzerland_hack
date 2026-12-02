import test from "node:test";
import assert from "node:assert/strict";
import { analyze } from "../src/uptime.mjs";

const S = 1000;
// observedHead: the chain's consumed sequence; consumed: what our verified replay reached.
const p = (sec, observedHead, consumed, ok = true) => ({ t: sec * S, observedHead, consumed, ok });
const opts = { maxGapMs: 20 * S };

test("a quiet inbox is healthy, not stale", () => {
  const r = analyze([p(0, 5, 5), p(5, 5, 5), p(10, 5, 5)], opts);
  assert.equal(r.spanMs, 10 * S);
  assert.equal(r.healthyMs, 10 * S);
  assert.equal(r.quietMs, 10 * S);
  assert.equal(r.incidents.length, 0);
  assert.equal(r.availability, 1);
});

test("healthy progress: chain advances and we follow", () => {
  const r = analyze([p(0, 5, 5), p(5, 7, 7), p(10, 9, 9)], opts);
  assert.equal(r.healthyMs, 10 * S);
  assert.equal(r.quietMs, 0);
  assert.equal(r.incidents.length, 0);
});

test("stale replay: chain head advanced, our verified head did not", () => {
  const r = analyze([p(0, 5, 5), p(5, 7, 5), p(10, 9, 5), p(15, 9, 9)], opts);
  assert.equal(r.incidents.length, 1);
  assert.equal(r.incidents[0].kind, "stale");
  assert.equal(r.incidents[0].durationMs, 15 * S - 0); // last healthy poll t=0 .. recovered at t=15
  assert.equal(r.staleMs, 15 * S);
  assert.equal(r.healthyMs, 0);
  assert.equal(r.incidents[0].recovered, true);
});

test("RPC outage: failed polls are not healthy and recover on the first ok poll", () => {
  const r = analyze([p(0, 5, 5), p(5, 0, 0, false), p(10, 0, 0, false), p(15, 5, 5)], opts);
  assert.equal(r.incidents.length, 1);
  assert.equal(r.incidents[0].kind, "outage");
  assert.equal(r.outageMs, 15 * S);
  assert.equal(r.longestGapMs, 15 * S);
  assert.deepEqual(r.recoveriesMs, [15 * S]);
});

test("restart: silence longer than maxGap is down time; recovery = first healthy poll after", () => {
  const r = analyze([p(0, 5, 5), p(5, 5, 5), p(65, 5, 5), p(70, 5, 5)], opts);
  assert.equal(r.incidents.length, 1);
  assert.equal(r.incidents[0].kind, "down");
  assert.equal(r.incidents[0].from, 5 * S);
  assert.equal(r.incidents[0].to, 65 * S);
  assert.equal(r.downMs, 60 * S);
  assert.equal(r.longestGapMs, 60 * S);
  assert.equal(r.healthyMs, 15 * S);
  assert.ok(Math.abs(r.availability - 15 / 70) < 1e-9);
});

test("an incident still open at the last poll is reported as not recovered", () => {
  const r = analyze([p(0, 5, 5), p(5, 8, 5), p(10, 8, 5)], opts);
  assert.equal(r.incidents[0].recovered, false);
  assert.deepEqual(r.recoveriesMs, []);
});

test("unsorted input and fewer than two polls", () => {
  assert.equal(analyze([p(0, 1, 1)], opts).spanMs, 0);
  assert.equal(analyze([], opts).availability, null);
  assert.equal(analyze([p(10, 5, 5), p(0, 5, 5)], opts).healthyMs, 10 * S);
});
