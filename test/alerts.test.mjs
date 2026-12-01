import { test } from "node:test";
import assert from "node:assert/strict";
import { inboxAlerts, alertLevel } from "../src/alerts.mjs";

test("full coverage → ok", () => {
  const a = inboxAlerts({ pairs: [{ i: 0 }, { i: 2 }], unbound: [], bareTxs: [] }, [{ seq: 1 }, { seq: 2 }, { seq: 3 }, { seq: 4 }]);
  assert.equal(alertLevel(a), "ok");
  assert.ok(a.some((x) => x.code === "full-coverage"));
});

test("bare payment → warn", () => {
  const a = inboxAlerts({ pairs: [], unbound: [], bareTxs: [{ i: 1 }] }, [{ seq: 10 }, { seq: 11 }]);
  assert.equal(alertLevel(a), "warn");
  assert.equal(a.find((x) => x.code === "bare-payment").seq, 11);
});

test("unbound seal → bad", () => {
  const a = inboxAlerts({ pairs: [], unbound: [{ i: 0, reason: "next entry has another poster" }], bareTxs: [] }, [{ seq: 5 }]);
  assert.equal(alertLevel(a), "bad");
  assert.ok(a.some((x) => x.code === "unbound-seal"));
});
