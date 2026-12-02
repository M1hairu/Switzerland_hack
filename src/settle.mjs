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

// ---- `bergwacht check-settlement` (#38): read-only proof against the deployed contract ----
const ZERO32 = `0x${"00".repeat(32)}`;

/** The `attest` arguments for a settlement receipt, exactly as `settle` builds them. */
export function attestArgs(r, creatorEvm) {
  return [creatorEvm, r.layerId, BigInt(r.layerHeight), `0x${r.stateRoot}`, `0x${r.validatorSetHash ?? ""}`, BigInt(r.transactionCount), `0x${r.pqcSignature}`];
}

/** The same 0x-hex root with its lowest bit flipped (a self-inverse, so a forged root is one bit away). */
export function flipBit(rootHex) {
  const h = rootHex.replace(/^0x/, "");
  const last = (parseInt(h.slice(-2), 16) ^ 1).toString(16).padStart(2, "0");
  return `0x${h.slice(0, -2)}${last}`;
}

/** The deployed contract address recorded in evidence/ONCHAIN.md, or null. */
export function contractFromOnchain(md) {
  return /BergwachtSettlement \(EVM\):\s*`(0x[0-9a-fA-F]{40})`/.exec(md)?.[1] ?? null;
}

const errName = (e) => e?.cause?.data?.errorName ?? e?.data?.errorName ?? /\b(BadAnchorSignature|KeyNotRegistered|PossessionNotProven)\b/.exec(`${e?.shortMessage ?? ""} ${e?.message ?? ""}`)?.[1] ?? (e?.shortMessage ?? e?.message ?? "revert");

/**
 * Only eth_call / eth_read: nothing is signed or sent. `client` is a viem public client (or a mock).
 * @returns {{accepted, acceptError, forgedReverted, forgedError, forgedRevertedAsExpected, stored, storedRoot, storedMatches}}
 */
export async function checkSettlement({ client, address, abi, args, from }) {
  const sim = (a) => client.simulateContract({ address, abi, functionName: "attest", args: a, account: from });
  const out = {};
  try { await sim(args); out.accepted = true; } catch (e) { out.accepted = false; out.acceptError = errName(e); }
  const forged = [...args]; forged[3] = flipBit(args[3]);
  try { await sim(forged); out.forgedReverted = false; } catch (e) { out.forgedReverted = true; out.forgedError = errName(e); }
  out.forgedRevertedAsExpected = out.forgedReverted && out.forgedError === "BadAnchorSignature";
  const k = await client.readContract({ address, abi, functionName: "key", args: [args[0], args[1], args[2], args[3]] });
  const s = await client.readContract({ address, abi, functionName: "settled", args: [k] });
  out.storedRoot = Array.isArray(s) ? s[0] : s.stateRoot;
  out.stored = out.storedRoot !== ZERO32;
  out.storedMatches = out.stored && out.storedRoot.toLowerCase() === args[3].toLowerCase();
  return out;
}

// ---- #265: an anchor is "final" only against the canonical finalized Diana batch ----
const bare = (h) => String(h ?? "").replace(/^0x/i, "").toLowerCase();

/**
 * Compare a settlement receipt's signed root with the chain's own record of that batch.
 * `rest` needs getBatch(rollupId, batchIndex) (the RDK RestClient). Never throws.
 * state: "final" (root equals the finalized batch's), "root-mismatch" (the chain has another root at
 * that index: a signed anchor is not a canonical one), "not-final" (same root, window open or
 * rejected), "unavailable" (the read failed or answered nothing usable: nothing is decided).
 */
export async function anchorFinality(receipt, rest) {
  let batch;
  try {
    batch = await rest.getBatch(receipt.rollupId, receipt.batchIndex);
  } catch (err) {
    const notFound = err?.status === 404 || /not found|404/i.test(String(err?.message ?? ""));
    return { state: "unavailable", error: String(err?.message ?? err), ...(notFound ? { notFound: true } : {}) };
  }
  if (!batch) return { state: "unavailable", error: `no batch ${receipt.batchIndex} returned`, notFound: true };
  if (Number(batch.batchIndex) !== Number(receipt.batchIndex)) return { state: "unavailable", error: `chain returned batch ${batch.batchIndex} for ${receipt.batchIndex}` };
  const chainRoot = bare(batch.stateRoot ?? batch.state_root);
  if (!chainRoot) return { state: "unavailable", error: "the chain's batch record carries no state root" };
  if (chainRoot !== bare(receipt.stateRoot)) return { state: "root-mismatch", chainRoot, receiptRoot: bare(receipt.stateRoot), status: batch.status };
  if (isRejected(batch.status ?? "") || !isFinal(batch.status ?? "")) return { state: "not-final", status: batch.status, chainRoot };
  return { state: "final", chainRoot };
}
