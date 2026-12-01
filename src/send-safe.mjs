// Durable broadcast: if the node returns a network error after the tx may have landed,
// look up the sequence before rebroadcasting — never double-post the same sequence.

/**
 * @typedef {object} SendDeps
 * @property {() => Promise<number|bigint>} sequence  current account sequence
 * @property {(seq: number) => Promise<string|undefined>} landed  tx hash if sequence was consumed
 * @property {() => Promise<string>} broadcast  submit once; throw on transport/node errors
 * @property {() => string} [failover]  label/switch endpoint after a lost attempt
 * @property {(msg: string) => void} [log]
 * @property {(ms: number) => Promise<void>} [sleep]
 */

/**
 * @param {SendDeps} deps
 * @param {{ attempts?: number, waitMs?: number, pollMs?: number }} [opts]
 * @returns {Promise<{ res: string, late: boolean }>}
 */
export async function sendSafely(deps, opts = {}) {
  const attempts = opts.attempts ?? 3;
  const waitMs = opts.waitMs ?? 1500;
  const pollMs = opts.pollMs ?? 400;
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const log = deps.log ?? (() => {});

  const seq0 = Number(await deps.sequence());
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await deps.broadcast();
      return { res, late: false };
    } catch (e) {
      lastErr = e;
      const msg = String(e?.message ?? e);
      if (!isNetworkError(msg)) throw e;
      log(`send-safe: network error on attempt ${i + 1}: ${msg.slice(0, 120)}`);
      await sleep(waitMs);
      // Did the sequence move? Then the tx landed despite the error — do not resend.
      const landed = await deps.landed(seq0).catch(() => undefined);
      if (landed) return { res: landed, late: true };
      const seqNow = Number(await deps.sequence());
      if (seqNow > seq0) {
        // Sequence consumed but hash not indexed yet: refuse to invent a second broadcast.
        throw new Error(`sequence ${seq0} was used but the transaction is not indexed yet`);
      }
      if (deps.failover) log(`send-safe: failover → ${deps.failover()}`);
      await sleep(pollMs);
    }
  }
  throw lastErr ?? new Error("send-safe: exhausted attempts");
}

export function isNetworkError(msg) {
  const s = String(msg).toLowerCase();
  // Explicit chain refusals are not transport blips — never retry those.
  if (/\bcode \d+\b/.test(s) || /insufficient funds|unauthorized|invalid signature|sequence mismatch/.test(s)) return false;
  if (/refus(ed|al)/.test(s) && !/fetch|econn|timed out|socket|network|503|502|504/.test(s)) return false;
  return /fetch failed|econn|etimedout|enetunreach|socket hang|network|503|502|504|econnreset|eai_again|timed out/.test(s);
}