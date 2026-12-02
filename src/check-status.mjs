// Three outcomes for a check against the chain, never two: a check that could not run is not a forgery.
//   valid       exit 0  VALID
//   invalid     exit 2  NOT VALID    the check completed and the chain disagrees
//   unreachable exit 3  NOT CHECKED  the transport failed and the check did not succeed
//
// "Unreachable" is decided at the transport (the fetch), never from message text: a receipt or
// ticket can put "fetch failed" or "timeout" into rollupId / layerId and see it echoed in a reason.

import { isValidRollupId } from "@qorechain/rdk";

const NET_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "ETIMEDOUT"]);

/** A fetch that threw: a network cause code, or an abort / timeout. Reads error fields, not the message. */
export function isTransportError(e) {
  if (!e || typeof e !== "object") return false;
  if (e.name === "TimeoutError" || e.name === "AbortError") return true;
  for (let i = 0, x = e; x && i < 5; i++, x = x.cause) {
    const code = x.code;
    if (typeof code === "string" && (NET_CODES.has(code) || code.startsWith("UND_ERR"))) return true;
  }
  return false;
}

/** Wrap a fetch; `failures` counts throws with a network cause, aborts, and HTTP 5xx / 429. A 404 is an answer. */
export function watchTransport(inner = globalThis.fetch) {
  let failures = 0;
  const wrapped = async (...args) => {
    let res;
    try { res = await inner(...args); } catch (e) { if (isTransportError(e)) failures++; throw e; }
    if (res && (res.status >= 500 || res.status === 429)) failures++;
    return res;
  };
  return { fetch: wrapped, get failures() { return failures; } };
}

/** Ids that may be put into a tx-search query: a valid rollup id with no quote, backslash or whitespace (as src/subscribe.mjs). */
export const queryRollupId = (id) => typeof id === "string" && isValidRollupId(id) && !/['"\\\s]/.test(id);

/** True when the node answers a fixed URL no input can influence (anything below 500). */
export async function nodeAnswers(url, fetchImpl = globalThis.fetch) {
  try { return (await fetchImpl(url, { signal: AbortSignal.timeout(8000) })).status < 500; } catch { return false; }
}

/**
 * Run `run` with globalThis.fetch wrapped (the RDK rest client and the inbox read through it).
 * A transport failure only counts if the fixed `probe` URL fails too; if the node answers it, the
 * failure came from our own request (a 500 on a malformed query), not from the network.
 */
export async function trackTransport(run, { probe } = {}) {
  const base = globalThis.fetch;
  const w = watchTransport(base);
  globalThis.fetch = w.fetch;
  let out;
  try { out = { value: await run() }; } catch (error) { out = { error }; } finally { globalThis.fetch = base; }
  let transportFailed = w.failures > 0;
  if (transportFailed && probe && (await nodeAnswers(probe, base))) transportFailed = false;
  return { ...out, transportFailed };
}

/** @param {{valid?: boolean, transportFailed?: boolean}} r */
export function classifyCheck({ valid, transportFailed } = {}) {
  if (valid === true) return "valid";
  return transportFailed ? "unreachable" : "invalid";
}

export const statusExit = (s) => ({ valid: 0, invalid: 2, unreachable: 3 })[s];
export const statusWord = (s) => ({ valid: "VALID", invalid: "NOT VALID", unreachable: "NOT CHECKED" })[s];

/** check:live (#202): with the chain up only the wanted exit passes; with it down only NOT CHECKED (3)
 *  passes, unless the row is refused before any request (`offline`, e.g. a query-injected rollup id). */
export function liveRowOk({ status, want, chainUp, offline }) {
  if (chainUp) return status === want;
  return status === (offline ?? 3);
}
