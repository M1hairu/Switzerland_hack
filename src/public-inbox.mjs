// Public inbox projection (#71). A public dashboard response must not carry an opened
// payment body, a memo, a creditor reference, or a Travel Rule person. Those stay in
// the auditor view, which returns the rows it was given.

// opened / openError: decrypted instruction, auditor only.
// memo / ref: payment text and creditor reference.
// o / b: sealed Travel Rule originator and beneficiary.
// f / g / n: family name, given name, legal name.
const PRIVATE = new Set(["opened", "openError", "memo", "ref", "o", "b", "f", "g", "n"]);

function strip(value) {
  if (Array.isArray(value)) return value.map(strip);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (PRIVATE.has(k)) continue;
    out[k] = strip(v);
  }
  return out;
}

/** A copy of inbox rows with opened bodies, memos, refs and Travel Rule persons removed. */
export function publicInbox(rows) {
  return rows.map(strip);
}

/** Auditor view: the same rows, opened bodies included. */
export function auditorInbox(rows) {
  return rows;
}
