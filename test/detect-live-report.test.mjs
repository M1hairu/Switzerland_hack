import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLog } from "../scripts/detect-live-report.mjs";

const log = [
  "2026-12-02T22:00:00.000Z observer on x  (independent re-execution)",
  "2026-12-02T22:00:02.000Z   batch 0: 2 posts re-executed, root aa…bb matches",
  "2026-12-02T22:10:00.000Z   event: batch 1 submitted in block 500 (ABCD…)",
  "2026-12-02T22:10:01.500Z   batch 1: 2 posts re-executed, root cc…dd matches",
].join("\n");

test("history on start is catch-up; a batch after an event is live and timed from the event", () => {
  const r = parseLog(log);
  assert.equal(r.catchUp.length, 1);
  assert.equal(r.catchUpMs, 2000);
  assert.equal(r.live.length, 1);
  assert.deepEqual([r.live[0].batch, r.live[0].height, r.live[0].eventToVerifyMs], [1, 500, 1500]);
});
