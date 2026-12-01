// Settlement receipt verification that still works after the chain drops batch records.
//
// Diana may delete finalized batch metadata after `finalized_batch_retention_blocks`. Anchors stay.
// We only fall back to the multilayer anchor when the 404 is *real pruning*: the batch REST is 404
// AND the matching anchor is older than the retention window. A young 404 is refused (not "fixed").

import { verifySettlementReceipt } from "@qorechain/rdk";
import { rdk } from "./lib.mjs";

async function getJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw Object.assign(new Error(`GET ${url} -> ${r.status}`), { status: r.status });
  return r.json();
}

function rootFromAnchor(a) {
  const raw = a?.state_root ?? a?.stateRoot;
  if (!raw) return undefined;
  if (typeof raw === "string" && raw.startsWith("0x")) return raw;
  if (typeof raw === "string" && /^[0-9a-fA-F]+$/.test(raw) && raw.length === 64) return `0x${raw}`;
  try { return `0x${Buffer.from(raw, "base64").toString("hex")}`; } catch { return undefined; }
}

/**
 * Why batch `index` is gone, or undefined if it has not been pruned (incl. young 404s).
 * @returns {Promise<{ reason: string, anchorRoot: string, age: number, retention: number }|undefined>}
 */
export async function batchPrunedReason(rollupId, layerId, index, restUrl = rdk.network.endpoints.rest) {
  const base = restUrl.replace(/\/$/, "");
  const status = await fetch(`${base}/qorechain/rdk/v1/batch/${encodeURIComponent(rollupId)}/${index}`).then((r) => r.status);
  if (status !== 404) return undefined;
  let retention = 432_000;
  try {
    const params = (await getJson(`${base}/qorechain/rdk/v1/params`)).params ?? {};
    retention = Number(params.finalized_batch_retention_blocks ?? params.finalizedBatchRetentionBlocks ?? retention);
  } catch { /* keep default */ }
  const height = Number((await getJson(`${base}/cosmos/base/tendermint/v1beta1/blocks/latest`)).block.header.height);
  const anchors = (await getJson(`${base}/qorechain/multilayer/v1/anchors/${encodeURIComponent(layerId)}`)).anchors ?? [];
  const a = anchors.find((x) => Number(x.layer_height ?? x.height) === Number(index));
  if (!a) return undefined;
  const age = height - Number(a.main_chain_height ?? a.mainChainHeight ?? 0);
  if (age < retention) return undefined; // young 404 ≠ pruning
  const anchorRoot = rootFromAnchor(a);
  if (!anchorRoot) return undefined;
  return {
    reason: `batch ${index} pruned (404; anchor age ${age} ≥ retention ${retention}); state root from multilayer anchor`,
    anchorRoot,
    age,
    retention,
  };
}

function reasonOf(v) {
  return String(v?.reason ?? v?.error ?? Object.entries(v?.checks ?? {}).filter(([, ok]) => !ok).map(([k]) => k).join(",") ?? "");
}

/**
 * @param {object} receipt
 * @param {{ client?: object, assumePruned?: boolean }} [opts]
 */
export async function verifyReceiptDurable(receipt, opts = {}) {
  const client = opts.client ?? rdk;
  if (!opts.assumePruned) {
    const v = await verifySettlementReceipt(receipt, { client });
    if (v.valid) return { ...v, pruned: false };
    if (!/not found|404|missing|unknown batch/i.test(reasonOf(v))) return { ...v, pruned: false };
  }
  const layerId = receipt.layerId ?? receipt.rollupId;
  const pruned = await batchPrunedReason(receipt.rollupId, layerId, receipt.batchIndex);
  if (!pruned) {
    const v = await verifySettlementReceipt(receipt, { client });
    return { ...v, pruned: false, prunedReason: "batch missing but retention gate refused anchor fallback" };
  }
  const root = pruned.anchorRoot;
  const rest = client.rest ?? client;
  const shimRest = new Proxy(rest, {
    get(target, prop, recv) {
      if (prop === "getBatch") {
        return async (rollupId, index) => {
          if (String(rollupId) === String(receipt.rollupId) && Number(index) === Number(receipt.batchIndex)) {
            return { rollupId, batchIndex: Number(index), stateRoot: root, status: "BATCH_STATUS_FINALIZED" };
          }
          return target.getBatch(rollupId, index);
        };
      }
      const val = Reflect.get(target, prop, recv);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
  const shimClient = client.rest ? { ...client, rest: shimRest } : shimRest;
  const v = await verifySettlementReceipt(receipt, { client: shimClient });
  return { ...v, pruned: true, prunedReason: pruned.reason };
}

/**
 * Dual-axis stamp: settlement (from batch status) × validity (independent re-execution).
 * final ∧ mismatch is the scary cell jurors should see.
 *
 * @param {object} p
 * @param {string} p.settlement  pending|final|rejected
 * @param {"reexec_ok"|"mismatch"|"unchecked"} p.validity
 * @param {object} [p.receipt]  optional settlement receipt object to annotate
 */
export function withValidityAxis(p) {
  const settlement = String(p.settlement ?? "pending").replace(/^BATCH_STATUS_/i, "").toLowerCase()
    .replace("finalized", "final").replace("challenged", "pending");
  const validity = p.validity ?? "unchecked";
  const stamp = { settlement, validity, scary: settlement === "final" && validity === "mismatch" };
  if (p.receipt && typeof p.receipt === "object") return { ...p.receipt, bergwacht: { ...(p.receipt.bergwacht ?? {}), ...stamp } };
  return stamp;
}
