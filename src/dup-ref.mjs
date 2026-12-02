// Repeated ISO 11649 creditor references (#74).
// rfCompact is not exported from compliance.mjs, so the one-line normaliser is duplicated:
// strip whitespace, then uppercase. Only a ref that passes rfValid is grouped.
import { rfValid } from "./compliance.mjs";

const rfCompact = (ref) => String(ref ?? "").replace(/\s+/g, "").toUpperCase();

/**
 * @param {{ seq: number, ref: string }[]} rows
 * @returns {{ ref: string, seqs: number[] }[]} each normalised RF that appears at least twice,
 *   ordered by ref. seqs stay in the order the rows were scanned.
 */
export function duplicateRefs(rows) {
  const groups = new Map();
  for (const row of rows) {
    const ref = rfCompact(row?.ref);
    if (!rfValid(ref)) continue;
    const seqs = groups.get(ref);
    if (seqs) seqs.push(row.seq);
    else groups.set(ref, [row.seq]);
  }
  return [...groups.entries()]
    .filter(([, seqs]) => seqs.length > 1)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([ref, seqs]) => ({ ref, seqs }));
}
