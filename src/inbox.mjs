// Reading a based rollup's inbox back from QoreChain.
import { fetchQledgerEntries, EMPTY_INBOX_ACC } from "@qorechain/rdk";
import { CHAIN, rest } from "./lib.mjs";

/** The inbox accumulator right after post `seq` (0 = before any post). */
export async function accAt(rollupId, seq) {
  if (Number(seq) === 0) return EMPTY_INBOX_ACC;
  const p = await rest.getPostedData(rollupId, seq);
  return p.inboxAcc;
}

/**
 * Entries `from + 1 .. to`, each tagged with its inbox sequence.
 * The chain keeps only commitments; the bytes are read back from the posting transactions.
 */
export async function entriesBetween(rollupId, from, to) {
  if (Number(to) <= Number(from)) return [];
  const accFrom = await accAt(rollupId, from);
  const entries = await fetchQledgerEntries(rest, { chainId: CHAIN, rollupId, from: BigInt(from), to: BigInt(to), accFrom });
  return entries.map((e, k) => ({ ...e, seq: Number(from) + 1 + k }));
}

/** The entries a batch consumed. */
export async function batchEntries(rollupId, batch) {
  return entriesBetween(rollupId, batch.inboxStart, batch.inboxEnd);
}
