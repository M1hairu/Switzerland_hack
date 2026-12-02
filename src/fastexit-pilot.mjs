// OFFLINE fast-exit pilot (#293). Drives >=100 distinct withdrawals through the exit relayer and
// ExitVaultMirror (#215) with a restart after payout, duplicate inputs, a circuit breaker on
// reserve / exposure, an empty reserve, and repayments that arrive late — and reconciles the LP
// reserve to the unit. No network, no keys of ours, no Diana account: the live pilot is #261 +
// the rest of #293 and is reported separately.

import { generatePqcKeypair } from "@qorechain/sdk";
import { bytesToHex } from "@qorechain/rdk";
import { signExitClaim, attestationPosts, EVM_CHAIN_ID_DIANA } from "./instant-exit.mjs";
import { collectExitQuorum, buildFrontArgs, exitIdOf, ExitVaultMirror } from "./exit-relayer.mjs";
import { computeExitAddress, feeWei, WEI_PER_UQOR } from "./exit-vault.mjs";

const norm = (h) => String(h).toLowerCase().replace(/^0x/, "");
const NOW = 1_900_000_000;
const DEADLINE = 2_000_000_000;

/**
 * The relayer with a circuit breaker. State lives in `events` (the journal): a restarted relayer is
 * `new PilotRelayer({ vault, events })` over the previous relayer's events. The vault, not the
 * journal, is the last word on "already paid".
 * limits: minReserveWei — no advance that would leave less than this in the vault;
 *         maxExposureWei — no advance that would take outstanding principal above this.
 */
export class PilotRelayer {
  constructor({ vault, quorum, memberKeys, events = [], limits = {}, crashAfterPayout = new Set() }) {
    Object.assign(this, { vault, quorum, memberKeys, events, limits, crashAfterPayout });
    this.peakOwedWei = 0n;
    this.stats = { duplicatesRefused: 0, recovered: 0, pausedExposure: 0, pausedReserve: 0, noLiquidity: 0, duplicateRepayments: 0, repayRetriesIgnored: 0 };
  }
  journaled(exitId) { return this.events.find((e) => e.type === "advance" && e.exitId === exitId); }
  repaidOf(exitId) { return this.events.filter((e) => e.type === "repayment" && e.exitId === exitId).reduce((s, e) => s + e.repaidWei, 0n); }

  /** @returns {{status:'paid'|'duplicate'|'recovered'|'paused'|'no-liquidity'|'refused', reason?:string}} */
  async advance(item) {
    const { claim, payout, inbox } = item;
    const exitId = norm(await exitIdOf(claim.batchIndex, claim.stateRoot, claim.withdrawalIndex));
    if (this.journaled(exitId)) { this.stats.duplicatesRefused++; return { status: "duplicate" }; }
    const { amount, fee, pay } = feeWei(claim.amountUqor, this.vault.feeBps);
    const { minReserveWei, maxExposureWei } = this.limits;
    if (minReserveWei !== undefined && this.vault.balanceWei - pay < minReserveWei) {
      this.stats.pausedReserve++; return { status: "paused", reason: "reserve" };
    }
    if (maxExposureWei !== undefined && this.vault.totalOwedWei + amount > maxExposureWei) {
      this.stats.pausedExposure++; return { status: "paused", reason: "exposure" };
    }
    const collected = collectExitQuorum(inbox, { vault: this.vault.target.vault, claim, memberKeys: this.memberKeys, chainId: this.vault.target.chainId, rollupId: this.vault.target.rollupId });
    if (!collected.signers.length) return { status: "refused", reason: "NotEnoughSigners" };
    const { exit, signers, sigs } = buildFrontArgs(this.quorum, collected, payout);
    const rec = { type: "advance", exitId, payout: norm(payout), amountWei: amount, payWei: pay, feeWei: fee };
    try {
      await this.vault.front(exit, signers, sigs, NOW);
    } catch (err) {
      if (err.code === "AlreadyFronted") {
        // paid on chain, but this relayer died before journaling it: record once, pay nothing
        this.events.push({ ...rec, recovered: true });
        this.stats.recovered++;
        return { status: "recovered" };
      }
      if (err.code === "NotEnoughLiquidity") { this.stats.noLiquidity++; return { status: "no-liquidity" }; }
      if (err.code) return { status: "refused", reason: err.code };
      throw err;
    }
    if (this.crashAfterPayout.has(exitId)) throw Object.assign(new Error("relayer crashed after payout"), { crashed: true });
    this.events.push(rec);
    if (this.limits.maxExposureWei !== undefined && this.vault.totalOwedWei > this.peakOwedWei) this.peakOwedWei = this.vault.totalOwedWei;
    return { status: "paid" };
  }

  /** After finality the chain pays the exit address; the sweep repays the vault. Idempotent. */
  async repay(exitId) {
    const adv = this.journaled(exitId);
    if (!adv) throw new Error("repay of an exit that was never advanced");
    if (this.repaidOf(exitId) >= adv.amountWei) { this.stats.repayRetriesIgnored++; return { repaidWei: 0n, skipped: true }; }
    this.vault.payExitAddress(adv.payout, adv.amountWei);
    const first = await this.vault.sweep(adv.payout);
    const again = await this.vault.sweep(adv.payout);
    if (again.repaidWei > 0n) this.stats.duplicateRepayments++;
    this.events.push({ type: "repayment", exitId, payout: adv.payout, repaidWei: first.repaidWei });
    return first;
  }
}

/** Independent bookkeeping from the event journal against the vault's own numbers. */
export function reconcile(events, vault, initialReserveWei) {
  const adv = events.filter((e) => e.type === "advance");
  const rep = events.filter((e) => e.type === "repayment");
  const sum = (xs, k) => xs.reduce((s, x) => s + x[k], 0n);
  const advancedPrincipalWei = sum(adv, "amountWei");
  const paidOutWei = sum(adv, "payWei");
  const feesFrontedWei = sum(adv, "feeWei");
  const repaidWei = sum(rep, "repaidWei");
  const repaidBy = new Map();
  for (const r of rep) repaidBy.set(r.exitId, (repaidBy.get(r.exitId) ?? 0n) + r.repaidWei);
  const done = adv.filter((a) => (repaidBy.get(a.exitId) ?? 0n) === a.amountWei);
  const z = {
    initialReserveWei, paidOutWei, repaidWei, advancedPrincipalWei, feesFrontedWei,
    availableReserveWei: initialReserveWei - paidOutWei + repaidWei,
    outstandingPrincipalWei: advancedPrincipalWei - repaidWei,
    feesRealisedWei: sum(done, "feeWei"),
    advances: adv.length, repaymentsCompleted: done.length,
  };
  const chk = (name, expected, actual) => ({ name, expected, actual, ok: expected === actual });
  z.checks = [
    chk("available reserve = initial − paid out + repaid (vault balance)", z.availableReserveWei, BigInt(vault.balanceWei)),
    chk("outstanding principal = advanced − repaid (vault owed)", z.outstandingPrincipalWei, BigInt(vault.totalOwedWei)),
    chk("advanced principal = paid out + fees", advancedPrincipalWei, paidOutWei + feesFrontedWei),
    chk("reserve + outstanding = initial reserve + fees fronted", BigInt(vault.balanceWei) + BigInt(vault.totalOwedWei), initialReserveWei + feesFrontedWei),
    chk("journal advances = vault fronted exits", BigInt(adv.length), BigInt(vault.frontedCount)),
    chk("no exit advanced twice in the journal", BigInt(adv.length), BigInt(new Set(adv.map((a) => a.exitId)).size)),
  ];
  z.ok = z.checks.every((c) => c.ok);
  return z;
}

async function buildInputs(n, { vaultAddress, initCodeHash, kps, members, target }) {
  const items = [];
  for (let i = 0; i < n; i++) {
    const payout = "0x" + (i + 1).toString(16).padStart(40, "0");
    const exitAddress = norm(await computeExitAddress(vaultAddress, payout, initCodeHash));
    const claim = { batchIndex: 100 + Math.floor(i / 10), stateRoot: (i % 10).toString(16).repeat(64).slice(0, 64), withdrawalIndex: i, amountUqor: BigInt(100_000 + i * 1000), exitAddress, deadline: DEADLINE };
    const inbox = kps.flatMap((kp, k) => attestationPosts({ vault: vaultAddress, member: members[k].slice(2), claims: [signExitClaim(target, kp.secretKey, claim)] }).map((payload) => ({ payload })));
    items.push({ claim, payout, inbox });
  }
  return items;
}

/** The whole offline campaign. Deterministic in its counts (keys are fresh, sizes are fixed). */
export async function runOfflineCampaign({ withdrawals = 120 } = {}) {
  if (withdrawals < 100) throw new Error("the pilot is at least 100 distinct withdrawals");
  const kps = [generatePqcKeypair(), generatePqcKeypair()];
  const members = ["0x" + "a1".repeat(20), "0x" + "b2".repeat(20)];
  const vaultAddress = "0x" + "11".repeat(20);
  const initCodeHash = "0x" + "55".repeat(32);
  const target = { evmChainId: EVM_CHAIN_ID_DIANA, vault: vaultAddress, chainId: "qorechain-offline", rollupId: "bw-offline" };
  const memberKeys = new Map(members.map((m, i) => [m.slice(2), bytesToHex(kps[i].publicKey)]));
  const initialReserveWei = 6n * 10n ** 18n;
  const vault = new ExitVaultMirror({ address: vaultAddress, members, memberKeys, threshold: 2, feeBps: 50, reserveWei: initialReserveWei, chainId: target.chainId, rollupId: target.rollupId, initCodeHash });
  const items = await buildInputs(withdrawals, { vaultAddress, initCodeHash, kps, members, target });
  const idOf = async (it) => norm(await exitIdOf(it.claim.batchIndex, it.claim.stateRoot, it.claim.withdrawalIndex));

  const events = [];
  const total = { duplicatesRefused: 0, recovered: 0, pausedExposure: 0, pausedReserve: 0, noLiquidity: 0, duplicateRepayments: 0, repayRetriesIgnored: 0 };
  const mk = (limits, crash) => new PilotRelayer({ vault, quorum: members, memberKeys, events, limits, crashAfterPayout: crash ?? new Set() });
  let relayer = mk({ maxExposureWei: 5n * 10n ** 18n });
  let restarts = 0;
  const exposureBreaker = { capWei: 5n * 10n ** 18n, peakOwedWei: 0n };
  const bank = () => { if (relayer.peakOwedWei > exposureBreaker.peakOwedWei) exposureBreaker.peakOwedWei = relayer.peakOwedWei; for (const k of Object.keys(total)) { total[k] += relayer.stats[k]; relayer.stats[k] = 0; } };
  const restart = (limits, crash) => { bank(); restarts++; relayer = mk(limits, crash); };
  const outstanding = () => events.filter((e) => e.type === "advance" && relayer.repaidOf(e.exitId) < e.amountWei).map((e) => e.exitId);
  const repayOldest = async (k) => { for (const id of outstanding().slice(0, k)) await relayer.repay(id); };

  // P1: 30 withdrawals; the relayer dies right after paying #19, a fresh one replays every input
  const crashId = await idOf(items[19]);
  relayer.crashAfterPayout = new Set([crashId]);
  for (const it of items.slice(0, 30)) {
    try { await relayer.advance(it); } catch (e) { if (!e.crashed) throw e; restart({ maxExposureWei: 5n * 10n ** 18n }); }
  }
  for (const it of items.slice(0, 30)) await relayer.advance(it); // duplicate inputs after the restart
  await repayOldest(25); // delayed repayment: 25 of the 30
  for (const id of outstanding().slice(0, 3)) await relayer.repay(id); // ... and a retry of a repaid one is a no-op
  const done = events.filter((e) => e.type === "repayment")[0]?.exitId;
  if (done) await relayer.repay(done);

  // P2: exposure breaker; when it pauses, late repayments free headroom and the item is retried
  for (const it of items.slice(30, 70)) {
    for (let tries = 0; ; tries++) {
      const r = await relayer.advance(it);
      if (r.status !== "paused") break;
      if (tries > 20) throw new Error("breaker never resumed");
      await repayOldest(5);
    }
  }
  // P3: reserve breaker, set so that it trips after a few more advances
  const floor = vault.balanceWei - 6n * 10n ** 17n;
  restart({ minReserveWei: floor });
  const held = [];
  const reserveBreaker = { floorWei: floor, paidBeforePause: 0, lowestBalanceWei: vault.balanceWei };
  for (const it of items.slice(70, 90)) {
    const r = await relayer.advance(it);
    if (r.status === "paused") held.push(it); else if (r.status === "paid") reserveBreaker.paidBeforePause++;
    if (vault.balanceWei < reserveBreaker.lowestBalanceWei) reserveBreaker.lowestBalanceWei = vault.balanceWei;
  }
  // P4: breaker off (an operator override): the vault itself refuses once the reserve is empty
  restart({});
  held.push(...items.slice(90));
  const queue = held;
  for (let guard = 0; queue.length && guard < 500; guard++) {
    const it = queue[0];
    const r = await relayer.advance(it);
    if (r.status === "no-liquidity") { await repayOldest(5); continue; }
    queue.shift();
  }
  // the end state: most repaid, the newest advances still outstanding
  const keep = 15;
  const open = outstanding();
  for (const id of open.slice(0, Math.max(0, open.length - keep))) await relayer.repay(id);
  bank();

  const vaultView = { balanceWei: vault.balanceWei, totalOwedWei: vault.totalOwedWei, frontedCount: vault.fronted.size };
  const reconciliation = reconcile(events, vaultView, initialReserveWei);
  const adv = events.filter((e) => e.type === "advance");
  return {
    initialReserveWei, vault: vaultView, events, reserveBreaker, exposureBreaker, reconciliation,
    counts: {
      distinct: new Set(items.map((i) => `${i.claim.batchIndex}:${i.claim.stateRoot}:${i.claim.withdrawalIndex}`)).size,
      paid: adv.length, restarts, ...total,
      repaid: reconciliation.repaymentsCompleted, outstanding: adv.length - reconciliation.repaymentsCompleted,
    },
  };
}

const f = (w) => `${w} wei (${(Number(w) / Number(WEI_PER_UQOR)).toFixed(0)} uqor)`;
export function renderReport(r) {
  const z = r.reconciliation, c = r.counts;
  return `# Fast-exit pilot — OFFLINE campaign (#293)

**OFFLINE.** Fixtures only: ExitVaultMirror + the exit relayer, fresh in-memory ML-DSA-87 keys, no network. These are not Diana numbers: no transaction, no LP account, no payout latency. The Diana pilot is blocked on #261 and is reported separately.

Generated by \`npm run fastexit-pilot:offline\` (src/fastexit-pilot.mjs). Amounts are wei of the vault's reserve token; 1 uqor = 10^12 wei.

## Counts

| | |
|---|---|
| distinct withdrawals | ${c.distinct} |
| payouts (advances) | ${c.paid} |
| completed repayments | ${c.repaid} |
| still outstanding (delayed repayment) | ${c.outstanding} |
| relayer restarts | ${c.restarts} |
| payout recovered after a crash (journaled once, paid once) | ${c.recovered} |
| duplicate inputs refused | ${c.duplicatesRefused} |
| breaker pauses on exposure / on reserve | ${c.pausedExposure} / ${c.pausedReserve} |
| refused by the vault for liquidity (breaker off) | ${c.noLiquidity} |
| repayments counted twice | ${c.duplicateRepayments} |

## Reconciliation

| line | amount |
|---|---|
| initial reserve | ${f(z.initialReserveWei)} |
| − paid out (advances, net of fee) | ${f(z.paidOutWei)} |
| + completed repayments | ${f(z.repaidWei)} |
| = available reserve | ${f(z.availableReserveWei)} |
| advanced principal | ${f(z.advancedPrincipalWei)} |
| outstanding principal | ${f(z.outstandingPrincipalWei)} |
| fees fronted (payout fees) | ${f(z.feesFrontedWei)} |
| fees realised (repayments complete) | ${f(z.feesRealisedWei)} |

Sum check: available reserve + outstanding principal = initial reserve + fees fronted — ${z.ok ? "HOLDS" : "BROKEN"}.

${z.checks.map((k) => `- ${k.ok ? "ok" : "FAIL"}: ${k.name}`).join("\n")}
`;
}
