// Network replay coverage: a dated count of independently replayed batches across rollups.
// A batch is `reproduced` only when BOTH the inbox range hash we recompute from the posts equals
// the batch's committed dataHash AND the replayed state root (and withdrawals root) equals the
// published one. A mismatch is `divergent`. Anything we could not check (pruned history, RPC
// failure, not qledger-v1, …) is `unchecked` and must say why; it is never counted as reproduced.
// Pure apart from the REST/replayer handed to coverRollup.

import { isRejected } from "./lifecycle.mjs";

const lower = (x) => (x === undefined || x === null || x === "" ? undefined : String(x).replace(/^0x/, "").toLowerCase());
const keyOf = (b) => `${b.batchIndex}@${b.submittedAt}`;

/** One batch: reproduced / divergent / unchecked(reason). */
export function classifyBatch({ stateRoot, replayedStateRoot, dataHash, replayedDataHash, withdrawalsOk = true }) {
  const v = { stateRoot, replayedStateRoot, dataHash, replayedDataHash };
  for (const [k, x] of Object.entries(v)) if (lower(x) === undefined) return { state: "unchecked", reason: `missing ${k}` };
  if (lower(dataHash) !== lower(replayedDataHash)) return { state: "divergent", reason: "inbox range hash differs from the committed dataHash" };
  if (lower(stateRoot) !== lower(replayedStateRoot) || withdrawalsOk === false) return { state: "divergent", reason: "replayed state differs from the published root" };
  return { state: "reproduced" };
}

/** Plain reason for a replay that could not finish. Rollup ids are masked. */
export function unreadableReason(err, rollupId) {
  const raw = String(err?.message ?? err);
  const m = rollupId && rollupId.length > 3 ? raw.split(rollupId).join("<rollup>") : raw;
  if (/no longer holds|pruned|not found in the node's transaction index/i.test(m)) return "history pruned by the node: cannot re-execute from genesis";
  if (/fetch failed|timeout|timed out|ECONN|ENOTFOUND|EAI_AGAIN|socket|abort|HTTP\s*[45]\d\d|\b(429|50\d)\b/i.test(m)) return `RPC failure: ${m.slice(0, 60)}`;
  return `replay error: ${m.slice(0, 80)}`;
}

/** Sum rollups into totals; consecutive unchecked batches with one reason become one range. */
export function tallyCoverage({ at, height, rollups = [] } = {}) {
  const out = { at, height, rollupsListed: rollups.length, rollupsCovered: 0, total: 0, reproduced: 0, divergent: 0, unchecked: 0, reasons: {}, rollups: [] };
  for (const r of rollups) {
    const row = { rollup: r.rollup, ...(r.idHash ? { idHash: r.idHash } : {}), total: 0, reproduced: 0, divergent: 0, unchecked: 0, ranges: [] };
    if (r.replayedAtHeight) row.replayedAtHeight = r.replayedAtHeight;
    if (r.reason) row.unreadable = r.reason;
    if (r.rejected) row.rejected = r.rejected;
    const seen = new Set();
    for (const b of [...(r.batches ?? [])].sort((x, y) => x.index - y.index)) {
      if (!["reproduced", "divergent", "unchecked"].includes(b.state)) throw new Error(`unknown state ${JSON.stringify(b.state)} for ${r.rollup} batch ${b.index}`);
      if (b.state === "unchecked" && !b.reason) throw new Error(`unchecked batch ${b.index} of ${r.rollup} has no reason`);
      if (seen.has(b.index)) throw new Error(`${r.rollup} batch ${b.index} counted twice`);
      seen.add(b.index);
      row.total++; row[b.state]++;
      if (b.state === "unchecked") {
        out.reasons[b.reason] = (out.reasons[b.reason] ?? 0) + 1;
        const last = row.ranges.at(-1);
        if (last && last.reason === b.reason && last.to === b.index - 1) last.to = b.index;
        else row.ranges.push({ from: b.index, to: b.index, reason: b.reason });
      }
      if (b.state === "divergent") (row.divergentBatches ??= []).push(b.index);
    }
    if (row.reproduced > 0) out.rollupsCovered++;
    for (const k of ["total", "reproduced", "divergent", "unchecked"]) out[k] += row[k];
    out.rollups.push(row);
  }
  out.reconciled = checkCoverage(out).length === 0;
  return out;
}

/** Problems found re-adding a tally (as saved in evidence/): empty when everything reconciles. */
export function checkCoverage(t) {
  const bad = [];
  const sum = (k) => (t.rollups ?? []).reduce((n, r) => n + (r[k] ?? 0), 0);
  if (t.reproduced + t.divergent + t.unchecked !== t.total) bad.push("reproduced + divergent + unchecked != total");
  for (const k of ["total", "reproduced", "divergent", "unchecked"]) if (sum(k) !== t[k]) bad.push(`rollups add up to ${sum(k)} ${k}, not ${t[k]}`);
  const reasons = {};
  for (const r of t.rollups ?? []) {
    if (r.reproduced + r.divergent + r.unchecked !== r.total) bad.push(`${r.rollup}: parts != total`);
    let covered = 0;
    for (const g of r.ranges ?? []) {
      if (!g.reason) bad.push(`${r.rollup}: unchecked range ${g.from}-${g.to} has no reason`);
      covered += g.to - g.from + 1; reasons[g.reason] = (reasons[g.reason] ?? 0) + g.to - g.from + 1;
    }
    if (covered !== r.unchecked) bad.push(`${r.rollup}: ranges cover ${covered} batches, ${r.unchecked} unchecked`);
  }
  if (JSON.stringify(Object.entries(reasons).sort()) !== JSON.stringify(Object.entries(t.reasons ?? {}).sort())) bad.push("reason counts differ from the ranges");
  return bad;
}

const allUnchecked = (list, reason) => list.map((b) => ({ index: b.batchIndex, state: "unchecked", reason }));

/** A rollup we did not start (budget exhausted): its listed batches are unchecked with `reason`. */
export async function skipRollup(r, { rest }, reason) {
  let list = [];
  try { list = (await rest.listBatches(r.rollupId)).filter((b) => !isRejected(b.status)); } catch (e) { return { rollup: r.rollupId, batches: [], reason: `${reason}; ${unreadableReason(e, r.rollupId)}` }; }
  return { rollup: r.rollupId, batches: allUnchecked(list, reason) };
}

/**
 * Replay one rollup and classify each of its non-rejected batches.
 * @param {{rollupId:string, executionVm?:string}} r
 * @param {{rest:object, newReplayer:(id:string)=>object}} deps  newReplayer: a Replayer that does not resume and has commitCheck on
 */
export async function coverRollup(r, { rest, newReplayer }) {
  const id = r.rollupId;
  const listed = async () => { try { return (await rest.listBatches(id)).filter((b) => !isRejected(b.status)); } catch { return []; } };
  if (r.executionVm !== "qledger-v1") return { rollup: id, batches: allUnchecked(await listed(), `not qledger-v1 (${r.executionVm || "unknown"})`) };
  let inbox;
  try { inbox = await rest.getInbox(id); } catch (e) { return { rollup: id, batches: [], reason: unreadableReason(e, id) }; }
  if (inbox.sequencing !== "based") return { rollup: id, batches: allUnchecked(await listed(), "not based (zk/private): not replayable") };
  const rp = newReplayer(id);
  let failure;
  try { await rp.sync(); } catch (e) { failure = unreadableReason(e, id); }
  if (!rp.batches) return { rollup: id, batches: [], reason: failure ?? "no batch listing" };
  const rejected = rp.batches.filter((b) => isRejected(b.status)).length;
  const batches = rp.batches.filter((b) => !isRejected(b.status)).map((b) => {
    const v = rp.verdicts?.get(keyOf(b));
    if (v?.valid === undefined) return { index: b.batchIndex, state: "unchecked", reason: failure ?? rp.stopped ?? "not reached by the replay" };
    if (v.valid === false) return { index: b.batchIndex, state: "divergent", reason: "replay disagrees with the published batch" };
    return {
      index: b.batchIndex,
      ...classifyBatch({ stateRoot: b.stateRoot, replayedStateRoot: v.honestRoot, dataHash: v.commit?.dataHash ?? b.dataHash, replayedDataHash: v.commit?.replayedDataHash, withdrawalsOk: v.valid !== false }),
    };
  });
  return { rollup: id, batches, ...(rejected ? { rejected } : {}) };
}

/**
 * Replace some rollups' rows (matched by idHash) in an earlier tally with freshly replayed ones and
 * recompute the totals from the rows. The rows kept from `prev` keep their own `replayedAtHeight`.
 */
export function mergeCoverage(prev, fresh, { at, height }) {
  const byHash = new Map(fresh.map((r) => [r.idHash, r]));
  for (const h of byHash.keys()) if (!prev.rollups.some((r) => r.idHash === h)) throw new Error(`rollup ${String(h).slice(0, 12)} is not in the previous tally`);
  const rollups = prev.rollups.map((r) => (byHash.has(r.idHash) ? { ...byHash.get(r.idHash), rollup: r.rollup } : r));
  const out = { ...prev, at, height, rollups, rollupsListed: rollups.length, rollupsCovered: rollups.filter((r) => r.reproduced > 0).length, reasons: {} };
  for (const k of ["total", "reproduced", "divergent", "unchecked"]) out[k] = rollups.reduce((n, r) => n + r[k], 0);
  for (const r of rollups) for (const g of r.ranges ?? []) out.reasons[g.reason] = (out.reasons[g.reason] ?? 0) + g.to - g.from + 1;
  out.reconciled = checkCoverage(out).length === 0;
  return out;
}
