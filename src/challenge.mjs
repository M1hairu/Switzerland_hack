// The watchtower's decision to challenge a batch, kept apart from the CLI so it can be tested.

/**
 * Should a fraud proof be sent for this batch now?
 * Gates, in order: the chain already rejected it → nothing to do; our replay did not find fraud →
 * never challenge; window closed → too late; our proof fails the local check → sending it would
 * forfeit the challenge. A failed earlier attempt (`lastAttempt.failed`) is no gate: it is retried.
 * @returns {{ send: boolean, reason: string }}
 */
export function challengeDecision({ batch, verdict, proofOk, windowOpen, alreadyRejected, lastAttempt }) {
  if (alreadyRejected) return { send: false, reason: "already rejected: nothing to challenge" };
  if (!verdict || verdict.valid !== false) return { send: false, reason: "our replay found no fraud" };
  if (!windowOpen) return { send: false, reason: "window already closed: too late to challenge" };
  if (!proofOk) return { send: false, reason: "our proof does not check locally (it would forfeit the challenge)" };
  if (lastAttempt?.failed) return { send: true, reason: "retry after a failed challenge" };
  return { send: true, reason: "fraud, proof holds, window open" };
}

/**
 * The challenger the watch loop uses. `handle` is the Replayer's onBatch; `retry` is called after
 * each sync. A failed send never throws (it would abort the sync and hide later batches): it is
 * remembered per batch and retried by `retry` while the window is open and the chain has not
 * rejected the batch. `onResult(batch, { kind, ... })`, kind: skipped | sent | byOther | failed.
 * A failure is reported once, on the first attempt that fails.
 */
export function makeChallenger({ send, fetchBatch, isRejected, isFinal, keyOf, onResult }) {
  const attempts = new Map(); // key → { failed, error, batch }
  const handle = async (b, v) => {
    const key = keyOf(b), last = attempts.get(key);
    const d = challengeDecision({ batch: b, verdict: v, proofOk: v?.proofChecks === true, windowOpen: !isFinal(b.status), alreadyRejected: Boolean(v?.rejected) || isRejected(b.status), lastAttempt: last });
    if (!d.send) { attempts.delete(key); return onResult(b, { kind: "skipped", reason: d.reason }); }
    try {
      await send(b, v);
    } catch (e) {
      const nb = await fetchBatch(b.batchIndex).catch(() => null);
      if (nb && isRejected(nb.status)) { attempts.delete(key); return onResult(b, { kind: "byOther", reason: "already rejected: another watchtower proved it first" }); }
      attempts.set(key, { failed: true, error: e.message, batch: b });
      if (!last?.failed) await onResult(b, { kind: "failed", error: e.message });
      return;
    }
    attempts.delete(key);
    return onResult(b, { kind: "sent", reason: d.reason });
  };
  const retry = async (verdicts) => {
    for (const [key, a] of [...attempts]) {
      try {
        const nb = await fetchBatch(a.batch.batchIndex).catch(() => null);
        if (!nb) continue; // cannot tell: keep it for the next sync
        if (isRejected(nb.status)) { attempts.delete(key); await onResult(a.batch, { kind: "byOther", reason: "already rejected: another watchtower proved it first" }); continue; }
        await handle({ ...a.batch, status: nb.status }, verdicts.get(key));
      } catch { /* a retry never stops the loop */ }
    }
  };
  return { handle, retry, pending: () => [...attempts.keys()] };
}
