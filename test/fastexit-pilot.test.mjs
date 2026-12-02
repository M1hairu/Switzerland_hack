// #293: OFFLINE pilot campaign — >=100 distinct withdrawals through the relayer + vault mirror,
// with restart after payout, duplicate inputs, circuit breaker, insufficient liquidity and delayed
// repayment, reconciled to the unit. Nothing here touches a chain or the Diana accounts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runOfflineCampaign, reconcile, renderReport } from "../src/fastexit-pilot.mjs";

let cached;
const campaign = () => (cached ??= runOfflineCampaign({ withdrawals: 120 }));

test("campaign: 120 distinct withdrawals, each paid at most once, none twice", async () => {
  const r = await campaign();
  assert.equal(r.counts.distinct, 120);
  assert.equal(r.counts.paid, r.vault.frontedCount, "journal payouts == vault fronted exits");
  assert.ok(r.counts.paid >= 100, `paid ${r.counts.paid}`);
  assert.equal(new Set(r.events.filter((e) => e.type === "advance").map((e) => e.exitId)).size, r.counts.paid);
});

test("campaign: every scenario actually happened", async () => {
  const c = (await campaign()).counts;
  assert.ok(c.restarts >= 1, "relayer restarted");
  assert.ok(c.recovered >= 1, "a payout that was not journaled before the crash was recovered, not repeated");
  assert.ok(c.duplicatesRefused >= 10, "duplicate inputs were refused");
  assert.ok(c.pausedExposure >= 1, "breaker paused on exposure");
  assert.ok(c.pausedReserve >= 1, "breaker paused on reserve");
  assert.ok(c.noLiquidity >= 1, "vault refused for liquidity with the breaker off");
  assert.ok(c.repaid >= 50 && c.outstanding >= 1, "repayments delayed: some done, some still outstanding");
  assert.equal(c.duplicateRepayments, 0, "a second sweep repays nothing");
});

test("reconciliation: reserve + outstanding principal = initial reserve + fees; every check ok", async () => {
  const { reconciliation: z } = await campaign();
  assert.equal(z.ok, true, JSON.stringify(z.checks.filter((k) => !k.ok)));
  assert.equal(z.availableReserveWei + z.outstandingPrincipalWei, z.initialReserveWei + z.feesFrontedWei);
  assert.equal(z.availableReserveWei, z.initialReserveWei - z.paidOutWei + z.repaidWei);
  assert.equal(z.outstandingPrincipalWei, z.advancedPrincipalWei - z.repaidWei);
  assert.equal(z.feesFrontedWei, z.advancedPrincipalWei - z.paidOutWei);
  assert.ok(z.feesRealisedWei > 0n && z.feesRealisedWei <= z.feesFrontedWei);
});

test("reconcile: a lost or invented unit is caught", async () => {
  const r = await campaign();
  const vault = { balanceWei: r.vault.balanceWei - 1n, totalOwedWei: r.vault.totalOwedWei, frontedCount: r.vault.frontedCount };
  assert.equal(reconcile(r.events, vault, r.initialReserveWei).ok, false);
  const vault2 = { ...vault, balanceWei: r.vault.balanceWei, totalOwedWei: r.vault.totalOwedWei + 1n };
  assert.equal(reconcile(r.events, vault2, r.initialReserveWei).ok, false);
  const dropped = r.events.filter((e, i) => i !== r.events.findIndex((x) => x.type === "repayment"));
  assert.equal(reconcile(dropped, r.vault, r.initialReserveWei).ok, false);
});

test("report: labelled OFFLINE, carries counts and the table", async () => {
  const md = renderReport(await campaign());
  assert.match(md, /OFFLINE/);
  assert.match(md, /not Diana|no Diana/i);
  assert.match(md, /available reserve/i);
  assert.match(md, /outstanding principal/i);
});

test("breaker: the reserve floor holds — some advances went out, none took the vault below the floor", async () => {
  const { reserveBreaker: b, counts } = await campaign();
  assert.ok(b.paidBeforePause >= 1, "advances were paid before the breaker tripped");
  assert.ok(counts.pausedReserve >= 1);
  assert.ok(b.lowestBalanceWei >= b.floorWei, `${b.lowestBalanceWei} < floor ${b.floorWei}`);
});

test("repayment: one repayment event per exit, never empty; a retry is ignored, not re-swept", async () => {
  const r = await campaign();
  const reps = r.events.filter((e) => e.type === "repayment");
  assert.equal(new Set(reps.map((e) => e.exitId)).size, reps.length);
  assert.ok(reps.every((e) => e.repaidWei > 0n));
  assert.ok(r.counts.repayRetriesIgnored >= 1);
});

test("breaker: outstanding principal never exceeded the exposure cap at any advance", async () => {
  const { exposureBreaker: b, counts } = await campaign();
  assert.ok(counts.pausedExposure >= 1 && b.peakOwedWei > 0n);
  assert.ok(b.peakOwedWei <= b.capWei, `peak ${b.peakOwedWei} > cap ${b.capWei}`);
});

test("reconcile: a partial repayment is not a completed repayment and realises no fee", () => {
  const events = [
    { type: "advance", exitId: "aa", payout: "p", amountWei: 100n, payWei: 99n, feeWei: 1n },
    { type: "repayment", exitId: "aa", payout: "p", repaidWei: 60n },
  ];
  const z = reconcile(events, { balanceWei: 1000n - 99n + 60n, totalOwedWei: 40n, frontedCount: 1 }, 1000n);
  assert.equal(z.ok, true);
  assert.equal(z.repaymentsCompleted, 0);
  assert.equal(z.feesRealisedWei, 0n);
  assert.equal(z.outstandingPrincipalWei, 40n);
});
