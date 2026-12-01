import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const run = spawnSync("node", ["redteam/run.mjs"], { encoding: "utf8" });
const rows = [...run.stdout.matchAll(/^(PASS|FAIL)\s+(\S+)\s+\[(\w+)\]/gm)].map((m) => ({ pass: m[1], id: m[2], kind: m[3] }));
const KINDS = ["attack", "control", "static", "model"];

test("runner passes and every case prints a known kind", () => {
  assert.equal(run.status, 0, run.stdout);
  assert.ok(rows.length >= 22);
  for (const r of rows) assert.ok(KINDS.includes(r.kind), `${r.id}: ${r.kind}`);
});

test("honest classification of the weak cases", () => {
  const k = Object.fromEntries(rows.map((r) => [r.id, r.kind]));
  assert.equal(k.A12, "static");
  assert.equal(k.A10, "model");
  assert.equal(k.A15, "model");
  assert.equal(k.A19, "model");
  assert.equal(k.A1, "attack");
  assert.equal(k.C1, "control");
});

test("summary line carries per-kind counts that add up", () => {
  const m = run.stdout.match(/^(\d+) attacks, (\d+) controls, (\d+) static, (\d+) model, (all passed|\d+ failed)$/m);
  assert.ok(m, run.stdout);
  const n = (kind) => rows.filter((r) => r.kind === kind).length;
  assert.deepEqual(m.slice(1, 5).map(Number), [n("attack"), n("control"), n("static"), n("model")]);
});

test("RESULTS.md has a kind column and the same summary", () => {
  const md = readFileSync("redteam/RESULTS.md", "utf8");
  assert.match(md, /\| ID \| Kind \| Result \|/);
  assert.match(md, /\d+ attacks, \d+ controls, \d+ static, \d+ model, all passed/);
  assert.ok(!/\*\*\d+\/\d+ passed\.\*\*/.test(md));
});
