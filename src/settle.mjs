// Guard for `bergwacht settle` (THREAT_MODEL T16): the EVM contract only checks who signed a root,
// not that the batch is past its challenge window, so the CLI must attest final batches only.
import { isFinal, isRejected } from "./lifecycle.mjs";

/**
 * @param {number} index  the batch the caller asked to settle
 * @param {{batchIndex:number, status:string}|null|undefined} batch  the chain's current record for it
 * @returns the record, when it is final
 */
export function assertFinal(index, batch) {
  if (!batch) throw new Error(`no batch ${index} on chain`);
  if (Number(batch.batchIndex) !== Number(index)) throw new Error(`chain returned batch ${batch.batchIndex} for ${index}: mismatch`);
  if (isRejected(batch.status ?? "") || !isFinal(batch.status ?? "")) throw new Error(`batch ${index} is not final (status ${batch.status}): refusing to settle`);
  return batch;
}
