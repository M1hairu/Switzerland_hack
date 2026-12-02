// Watchtower core: independent re-execution of a qledger-v1 rollup.
//
// The watchtower keeps its own copy of the rollup state, built only from data on QoreChain.
// For every batch, in submission order, it reads the inbox range the batch consumed, re-executes
// it on top of the last accepted state, and compares the state root and the withdrawals root with
// what the operator published. A mismatch yields a fraud proof that is checked locally before it
// is sent; the chain then re-executes the batch itself.
//
// The state after the last FINAL batch is saved to disk, so a rollup with a long history is
// replayed once; batches still inside their challenge window are re-checked on every sync, and a
// batch that the chain later rejects simply stops being applied.

import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import path from "node:path";
import {
  buildQledgerFraudProof, checkQledgerFraud, qledgerAccumulate, inboxRangeHash, isRestNotFound, withdrawalsRootMatches, QledgerLedger, bytesToHex, hexToBytes,
} from "@qorechain/rdk";
import { CHAIN, DIR, rest, ensureDir, ledgerFrom, ledgerToJson, log } from "./lib.mjs";
import { batchEntries, accAt, entriesBetween } from "./inbox.mjs";
import { replayDetailed } from "./replay.mjs";

import { isFinal, isRejected } from "./lifecycle.mjs";
import { standingFraud, takeOverDecision } from "./escape.mjs";
export { isFinal, isRejected };
const order = (a, b) => a.submittedAt - b.submittedAt || a.batchIndex - b.batchIndex;
export const batchKey = (b) => `${b.batchIndex}@${b.submittedAt}`;

/**
 * Every batch of a rollup, rejected ones included. The chain's batch listing leaves rejected
 * batches out, so a watchtower that only lists would never see a batch another watchtower already
 * proved wrong. We fill the gaps and probe past the last listed index until the first 404.
 * An index is not terminal: the chain reuses a rejected batch's index for the resubmission, which
 * can be rejected in turn. So nothing is cached; each gap costs one getBatch per sync.
 */
export async function allBatches(rollupId) {
  const have = new Map((await rest.listBatches(rollupId)).map((b) => [b.batchIndex, b]));
  const get = async (i) => {
    try { return await rest.getBatch(rollupId, i); }
    catch (err) {
      if (isRestNotFound(err)) return null;
      throw err;
    }
  };
  const max = Math.max(-1, ...have.keys());
  for (let i = 0; i < max; i++) if (!have.has(i)) { const b = await get(i); if (b) have.set(i, b); }
  for (let i = max + 1; ; i++) { const b = await get(i); if (!b) break; have.set(i, b); }
  return [...have.values()];
}

const wJson = (ws) => ws.map((w) => ({ index: String(w.index), recipient: w.recipient, amount: String(w.amount) }));

/** Log a new alert when a watch condition first occurs. */
export function watchAlerts(rollup) {
  let delayedSequence = 0;
  let reserveDeficit = false;
  return {
    roots(b, v, fresh) {
      if (!fresh || v.rejected || v.valid !== false) return;
      const stateMismatch = !v.stateOk;
      log({
        kind: "fraud-detected", rollup, index: b.batchIndex, submittedAt: b.submittedAt,
        stateMismatch, withdrawalsMismatch: !v.withdrawalsOk,
        ...(stateMismatch ? { root: b.stateRoot, honest: v.honestRoot } : {}),
      });
    },

    async delay(tip, stallBlocks) {
      const consumed = tip.inboxEnd;
      const inbox = await rest.getInbox(rollup);
      const liveConsumed = Number(inbox.consumedSequence);
      if (liveConsumed !== consumed) {
        return { takeOver: false, reason: `the chain moved (consumed #${liveConsumed}, our tip #${consumed}); re-sync first`, alert: false };
      }
      const head = Number(inbox.headSequence);
      const firstSequence = consumed + 1;
      const first = head > consumed ? (await entriesBetween(rollup, consumed, firstSequence).catch(() => []))[0] : undefined;
      const oldestPendingHeight = first && Number(first.height);
      const tipHeight = first && await rest.getLatestHeight();
      const d = takeOverDecision({ head, consumed, oldestPendingHeight, tipHeight, stallBlocks, unresolvedFraud: tip.standingFraud });

      if (consumed >= delayedSequence) delayedSequence = 0;
      const alert = d.takeOver && firstSequence !== delayedSequence;
      if (alert) {
        log({
          kind: "batch-delay", rollup, firstSequence, lastSequence: head,
          waitedBlocks: tipHeight - oldestPendingHeight, limitBlocks: stallBlocks, reason: d.reason,
        });
        delayedSequence = firstSequence;
      }
      return { ...d, alert };
    },

    reserve(s) {
      if (s.unknown) return false;
      const alert = !s.ok && !reserveDeficit;
      reserveDeficit = !s.ok;
      if (alert) log({ kind: "solvency-breach", rollup, escrow: String(s.escrow), liabilities: String(s.liabilities) });
      return alert;
    },
  };
}

export class Replayer {
  /**
   * @param {string} rollupId
   * @param {{ ours?: Set<string>, resume?: boolean, prepareProofs?: boolean }} [opts] `ours`: addresses whose batches we remember;
   *   `resume: false` ignores a saved snapshot, so every batch is re-executed by this process (public dashboard)
   */
  constructor(rollupId, { ours = new Set(), listBatches = allBatches, resume = true, prepareProofs = true, commitCheck = false, source, checkpoint, deadline, concurrency = 1 } = {}) {
    this.src = source ?? { entries: batchEntries, accAt };
    this.cp = checkpoint; // { file, every = 250, keep = 6 }: resumable coverage scan (#291)
    this.deadline = deadline ?? Infinity;
    this.concurrency = Math.max(1, concurrency);
    this.commitCheck = commitCheck; // also recompute each batch's inbox range hash (network coverage)
    this.rollupId = rollupId;
    this.ours = ours;
    this.listBatches = listBatches;
    this.prepareProofs = prepareProofs;
    this.queue = Promise.resolve(); // syncs run one after the other (watch loop, events, solvency)
    this.reported = new Map(); // batchKey → status last handed to an onBatch callback
    this.env = { chainId: CHAIN, rollupId };
    this.file = path.join(DIR, `replay-${rollupId}.json`);
    this.final = { lastSubmittedAt: -1, inboxEnd: 0, ledger: [], links: [], withdrawals: {}, ourBatches: [] };
    if (resume && existsSync(this.file)) {
      try {
        const saved = JSON.parse(readFileSync(this.file, "utf8"));
        // Older checkpoints could include withdrawals from batches replayed after the final batch.
        saved.withdrawals = Object.fromEntries(Object.entries(saved.withdrawals).filter(([index]) => Number(index) <= saved.batchIndex));
        this.final = saved;
      } catch { /* start over */ }
    }
    this.verdicts = new Map(); // batchKey → { valid, ... } for batches seen this session
  }

  save() {
    ensureDir();
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.final), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  /** Check one batch against `ledger`/`links` (mutated only when the batch is valid). */
  async check(b, ledger, links) {
    const v = await this.checkState(b, ledger, links);
    if (!this.commitCheck) return v;
    // The committed inbox range hash, recomputed from the posts and the chain's accumulator at inboxStart.
    const from = BigInt(b.inboxStart), accFrom = await (this.pre?.get(batchKey(b))?.acc ?? this.src.accAt(this.rollupId, b.inboxStart));
    const entries = v.entries ?? await this.src.entries(this.rollupId, b);
    const accTo = qledgerAccumulate({ ...this.env, from, accFrom, entries });
    const replayedDataHash = bytesToHex(inboxRangeHash({ ...this.env, from, to: BigInt(b.inboxEnd), accFrom, accTo }));
    return { ...v, commit: { dataHash: b.dataHash, replayedDataHash } };
  }

  async checkState(b, ledger, links) {
    const entries = await (this.pre?.get(batchKey(b))?.entries ?? this.src.entries(this.rollupId, b));
    const next = ledger.clone();
    const nextLinks = new Map(links);
    const r = replayDetailed(this.env, next, entries, nextLinks);
    const stateOk = bytesToHex(r.stateRoot) === b.stateRoot.toLowerCase();
    const wOk = withdrawalsRootMatches(b.withdrawalsRoot, r.withdrawalsRoot, Boolean(b.withdrawalsRootReduced));
    if (stateOk && wOk) {
      return { valid: true, entries, executed: r.executed, withdrawals: r.withdrawals, ledger: next, links: nextLinks, honestRoot: bytesToHex(r.stateRoot) };
    }
    if (!this.prepareProofs) {
      return { valid: false, entries, stateOk, withdrawalsOk: wOk, honestRoot: bytesToHex(r.stateRoot) };
    }
    const accFrom = await accAt(this.rollupId, b.inboxStart);
    const { proof, honest } = buildQledgerFraudProof(this.env, ledger.clone(), accFrom, entries);
    const claim = {
      inboxStart: BigInt(b.inboxStart), inboxEnd: BigInt(b.inboxEnd), dataHash: hexToBytes(b.dataHash),
      prevStateRoot: hexToBytes(b.prevStateRoot), stateRoot: hexToBytes(b.stateRoot), withdrawalsRoot: hexToBytes(b.withdrawalsRoot),
    };
    let proofChecks = false;
    try { proofChecks = checkQledgerFraud(this.env, claim, proof) === true; } catch { proofChecks = false; }
    return { valid: false, entries, stateOk, withdrawalsOk: wOk, honestRoot: bytesToHex(honest.stateRoot), proof, proofChecks };
  }

  /**
   * Replay every batch in submission order.
   * @param {{ onBatch?: (b: object, verdict: object, fresh: boolean) => void | Promise<void> }} [opts]
   * @returns tip: the state after the last non-rejected batch, plus per-batch withdrawals
   */
  /**
   * Hand a batch to `onBatch` when it is new to the callback or its status changed. Tracked apart
   * from `verdicts`, so a sync without a callback (solvency, status) never marks a batch as
   * reported: a fraud verdict always reaches the watch loop that challenges.
   */
  async report(onBatch, b, key) {
    if (!onBatch || this.reported.get(key) === b.status) return;
    const fresh = !this.reported.has(key);
    await onBatch(b, this.verdicts.get(key), fresh);
    this.reported.set(key, b.status); // only once the callback went through: a throw means "report again"
  }

  sync(opts = {}) {
    const run = this.queue.then(() => this.syncOnce(opts));
    this.queue = run.catch(() => {});
    return run;
  }

  /** Keep the verdicts so far plus the last few state snapshots (bounded), atomically. */
  writeCheckpoint(done, snaps) {
    const keep = this.cp.keep ?? 6;
    while (snaps.length > keep) snaps.shift();
    ensureDir();
    const tmp = `${this.cp.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ rollupId: this.rollupId, done, snaps }), { mode: 0o600 });
    renameSync(tmp, this.cp.file);
  }

  /**
   * Load the checkpoint and check every stored position against the chain's current listing (same
   * batch, same published state root and data hash, same rejected flag). The first disagreement
   * truncates the history there, and the newest snapshot at or before it is where the run restarts.
   */
  restore(batches) {
    const fresh = { start: 0, done: [], snaps: [] };
    let saved;
    try { saved = JSON.parse(readFileSync(this.cp.file, "utf8")); } catch { return fresh; }
    if (saved.rollupId !== this.rollupId || !Array.isArray(saved.done) || !Array.isArray(saved.snaps)) return fresh;
    let ok = 0;
    for (; ok < saved.done.length && ok < batches.length; ok++) {
      const e = saved.done[ok], b = batches[ok];
      if (e.k !== batchKey(b) || e.s !== b.stateRoot || e.d !== b.dataHash || Boolean(e.r) !== isRejected(b.status)) break;
      if (e.v?.valid && !e.r && String(e.v.honestRoot).toLowerCase() !== String(b.stateRoot).toLowerCase()) break;
    }
    const snaps = saved.snaps.filter((x) => x.pos <= ok);
    const snap = snaps.at(-1);
    const start = snap?.pos ?? 0;
    const done = saved.done.slice(0, start);
    for (let i = 0; i < start; i++) this.verdicts.set(done[i].k, { ...done[i].v, status: batches[i].status, ...(done[i].r ? { rejected: true } : {}) });
    return { start, done, snaps, snap };
  }

  async syncOnce({ onBatch } = {}) {
    const batches = (await this.listBatches(this.rollupId)).sort(order);
    this.batches = batches; // the listing this sync judged (the dashboard shows the same one)
    let ledger = ledgerFrom(this.final.ledger);
    let links = new Map(this.final.links);
    let inboxEnd = this.final.inboxEnd;
    let canAdvance = true;
    const withdrawals = { ...this.final.withdrawals };
    const ourBatches = [...(this.final.ourBatches ?? [])];
    const ledgerAt = new Map(); // batchIndex → state after it (this sync's non-final batches + the final one)
    if (this.final.batchIndex !== undefined) ledgerAt.set(this.final.batchIndex, ledger);
    const pending = [];
    let start = 0, done = [], snaps = [];
    if (this.cp && this.commitCheck) {
      const r = this.restore(batches);
      ({ start, done, snaps } = r);
      if (r.snap) { ledger = ledgerFrom(r.snap.ledger); links = new Map(r.snap.links); inboxEnd = r.snap.inboxEnd; Object.assign(withdrawals, r.snap.withdrawals); }
    }
    this.pre = new Map();
    const prefetch = (pos) => {
      for (let j = pos; j < Math.min(batches.length, pos + this.concurrency); j++) {
        const q = batches[j], k = batchKey(q);
        if (this.pre.has(k) || isRejected(q.status)) continue;
        const p = { entries: this.src.entries(this.rollupId, q), acc: this.src.accAt(this.rollupId, q.inboxStart) };
        p.entries.catch(() => {}); p.acc.catch(() => {});
        this.pre.set(k, p);
      }
    };
    const snapshot = (pos) => ({ pos, ledger: ledgerToJson(ledger), links: [...links], inboxEnd, withdrawals: { ...withdrawals } });
    let pos = start;
    try {
    for (; pos < batches.length; pos++) {
      const b = batches[pos];
      if (Date.now() > this.deadline) { this.stopped = "run budget exhausted: the replay of this rollup did not complete"; break; }
      if (this.concurrency > 1) prefetch(pos);
      if (b.submittedAt < this.final.lastSubmittedAt ||
        (b.submittedAt === this.final.lastSubmittedAt && b.batchIndex <= (this.final.batchIndex ?? Infinity))) continue;
      const key = batchKey(b);
      if (isRejected(b.status)) {
        let own = this.verdicts.get(key) ?? {};
        // Rejected before we got to it (another watchtower was faster): re-execute anyway, so the
        // log says whether our replay agrees with the chain's verdict.
        if (own.valid === undefined) own = await this.check(b, ledger, links).catch(() => ({}));
        this.verdicts.set(key, { ...own, status: b.status, rejected: true });
        if (this.cp) done.push({ k: key, s: b.stateRoot, d: b.dataHash, r: 1, v: { valid: own.valid, honestRoot: own.honestRoot, commit: own.commit } });
        await this.report(onBatch, b, key);
        continue;
      }
      let v;
      try { v = await this.check(b, ledger, links); } finally { this.pre.delete(key); }
      // commitCheck (network coverage over thousands of batches): keep the verdict, not the state it was built from
      this.verdicts.set(key, this.commitCheck ? { valid: v.valid, honestRoot: v.honestRoot, commit: v.commit, status: b.status } : { ...v, status: b.status });
      if (v.valid) {
        ledger = v.ledger; links = v.links; inboxEnd = b.inboxEnd;
        if (!this.commitCheck) ledgerAt.set(b.batchIndex, ledger);
        if (v.withdrawals.length) withdrawals[b.batchIndex] = wJson(v.withdrawals);
        if (v.entries.some((e) => this.ours.has(e.poster.replace(/^deposit:/, "")))) {
          ourBatches.push({ index: b.batchIndex, submittedAt: b.submittedAt, final: isFinal(b.status) });
        }
        if (canAdvance && isFinal(b.status)) {
          this.final = { batchIndex: b.batchIndex, lastSubmittedAt: b.submittedAt, inboxEnd: b.inboxEnd, ledger: ledgerToJson(ledger), links: [...links], withdrawals: { ...withdrawals }, ourBatches: ourBatches.filter((o) => o.final) };
        } else {
          canAdvance = false;
          pending.push(b.batchIndex);
        }
      } else {
        canAdvance = false; // a fraudulent batch is never applied; later ones are judged on the honest state
      }
      if (this.cp) {
        const sv = this.verdicts.get(key);
        done.push({ k: key, s: b.stateRoot, d: b.dataHash, v: { valid: sv.valid, honestRoot: sv.honestRoot, commit: sv.commit } });
        if (done.length % (this.cp.every ?? 250) === 0) { snaps.push(snapshot(pos + 1)); this.writeCheckpoint(done, snaps); }
      }
      await this.report(onBatch, b, key);
    }
    } finally {
      // an RPC failure or the deadline: keep everything verified so far, so the next run starts here
      if (this.cp && this.commitCheck && done.length) { snaps.push(snapshot(done.length)); this.writeCheckpoint(done, snaps); }
      this.pre = undefined;
    }
    this.save();
    // A batch our replay proved wrong that the chain still lists as standing (judged on this
    // sync's listing, so a rejected index the chain has since reused does not linger).
    this.tip = { ledger, links, inboxEnd, withdrawals, pending, ourBatches, ledgerAt, standingFraud: standingFraud(batches, this.verdicts, batchKey) };
    return this.tip;
  }

  /**
   * The state including posts not yet in any batch: what the next batch will produce.
   * Used for L2 nonces and balances.
   */
  async preview() {
    const tip = this.tip ?? (await this.sync());
    const inbox = await rest.getInbox(this.rollupId);
    const entries = await entriesBetween(this.rollupId, tip.inboxEnd, inbox.headSequence);
    const ledger = tip.ledger.clone();
    const links = new Map(tip.links);
    const r = replayDetailed(this.env, ledger, entries, links);
    return { ledger, links, entries, executed: r.executed, withdrawals: r.withdrawals, head: inbox.headSequence };
  }
}

export { QledgerLedger };
