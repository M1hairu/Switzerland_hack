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
 * Decide, send, and on failure ask the chain whether somebody else got there first.
 * A failure that is not "already rejected" is recorded and rethrown, so the caller (the Replayer's
 * onBatch) does not mark the batch reported and the next sync decides again.
 * @returns {Promise<{ sent: boolean, reason: string, byOther?: boolean }>}
 */
export async function attemptChallenge({ batch, verdict, proofOk, windowOpen, lastAttempt, send, fetchBatch, isRejected, record = () => {} }) {
  const d = challengeDecision({ batch, verdict, proofOk, windowOpen, alreadyRejected: Boolean(verdict?.rejected) || isRejected(batch.status), lastAttempt });
  if (!d.send) return { sent: false, reason: d.reason };
  try {
    await send();
    record(undefined);
    return { sent: true, reason: d.reason };
  } catch (e) {
    const nb = await fetchBatch().catch(() => null);
    if (nb && isRejected(nb.status)) { record(undefined); return { sent: false, reason: "already rejected: another watchtower proved it first", byOther: true }; }
    record({ failed: true, error: e.message });
    throw e;
  }
}
