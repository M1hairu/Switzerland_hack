// Three outcomes for a check against the chain, never two: a check that could not run is not a forgery.
//   valid       exit 0  VALID
//   invalid     exit 2  NOT VALID    the check completed and the chain disagrees
//   unreachable exit 3  NOT CHECKED  network, timeout, DNS or fetch failure; nothing was decided

const NETWORK = /fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|EPIPE|UND_ERR|socket hang up|getaddrinfo|network error|timed? ?out|timeout|aborted|failed: (?:5\d\d|429)\b/i;

function looksUnreachable(e) {
  for (let i = 0; e && i < 5; i++, e = e.cause) {
    if (e.name === "TimeoutError" || e.name === "AbortError") return true;
    if (NETWORK.test(`${e.code ?? ""} ${e.message ?? (typeof e === "string" ? e : "")}`)) return true;
  }
  return false;
}

/** @param {{valid?: boolean, reason?: string, error?: unknown}} r  a verifier result and/or a thrown error */
export function classifyCheck({ valid, reason, error } = {}) {
  if (valid === true) return "valid";
  if (error !== undefined && looksUnreachable(error)) return "unreachable";
  if (reason && looksUnreachable({ message: reason })) return "unreachable";
  return "invalid";
}

export const statusExit = (s) => ({ valid: 0, invalid: 2, unreachable: 3 })[s];
export const statusWord = (s) => ({ valid: "VALID", invalid: "NOT VALID", unreachable: "NOT CHECKED" })[s];
