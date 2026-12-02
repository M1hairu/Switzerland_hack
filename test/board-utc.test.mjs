// #277: the board snapshot time is shown in UTC (the docs quote UTC), never in the viewer's local zone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const m = html.match(/\/\* utc-time:start \*\/([\s\S]*?)\/\* utc-time:end \*\//);
assert.ok(m, "web/index.html has a /* utc-time:start */ … /* utc-time:end */ block");
const { utcStamp } = vm.runInNewContext(`${m[1]}; ({ utcStamp })`, {});

test("utcStamp renders the snapshot time in UTC, minute precision", () => {
  assert.equal(utcStamp("2026-12-01T23:22:20.501Z"), "2026-12-01 23:22 UTC");
  assert.equal(utcStamp("2026-12-01T23:22:20+02:00"), "2026-12-01 21:22 UTC");
});

test("utcStamp of nothing or garbage is a dash, not 'Invalid Date'", () => {
  assert.equal(utcStamp(null), "–");
  assert.equal(utcStamp("nope"), "–");
});

test("the board note uses utcStamp, not toLocaleString", () => {
  assert.match(html, /utcStamp\(b\.at\)/);
  assert.doesNotMatch(html, /new Date\(b\.at\)\.toLocale/);
});
