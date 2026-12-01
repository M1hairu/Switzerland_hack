// Push, not poll: the watchtower subscribes to the chain's batch_submitted events over the
// CometBFT WebSocket, so it checks a batch the moment the block that carries it is committed.
// Polling every few seconds lost the challenge race to other watchtowers by 1–2 blocks.

import { isValidRollupId } from "@qorechain/rdk";

/** CometBFT event query for batch submissions to one rollup. */
export function batchQuery(rollupId) {
  if (!isValidRollupId(rollupId) || /['"\\\s]/.test(rollupId)) throw new Error(`bad rollup id for an event query: ${rollupId}`);
  return `tm.event='Tx' AND batch_submitted.rollup_id='${rollupId}'`;
}

/**
 * Batches of `rollupId` announced by one WebSocket message (none for acks and other rollups).
 * CometBFT flattens events to `type.attr → [values]`, one entry per event in the tx, in order.
 * @returns {{ rollupId: string, batchIndex: number, height: number, txHash: string }[]}
 */
export function parseBatchEvent(msg, rollupId) {
  const ev = msg?.result?.events;
  if (!ev) return [];
  const ids = ev["batch_submitted.rollup_id"] ?? [];
  const idx = ev["batch_submitted.batch_index"] ?? [];
  const height = Number(ev["tx.height"]?.[0] ?? msg.result.data?.value?.TxResult?.height ?? 0);
  const txHash = ev["tx.hash"]?.[0] ?? "";
  const out = [];
  ids.forEach((id, i) => {
    if (id === rollupId && idx[i] !== undefined) out.push({ rollupId, batchIndex: Number(idx[i]), height, txHash });
  });
  return out;
}

/**
 * Subscribe and call `onBatch` for each announced batch; reconnects after a drop.
 * @returns {() => void} stop
 */
export function subscribeBatches(wsUrl, rollupId, onBatch, { onState = () => {} } = {}) {
  if (typeof WebSocket === "undefined") throw new Error("--subscribe needs a global WebSocket (Node.js 22+)");
  let ws, stopped = false;
  const open = () => {
    ws = new WebSocket(wsUrl);
    ws.onopen = () => {
      ws.send(JSON.stringify({ jsonrpc: "2.0", method: "subscribe", id: 1, params: { query: batchQuery(rollupId) } }));
      onState("subscribed");
    };
    ws.onmessage = (m) => {
      let j;
      try { j = JSON.parse(m.data); } catch { return; }
      for (const b of parseBatchEvent(j, rollupId)) onBatch(b);
    };
    ws.onclose = () => { if (!stopped) { onState("reconnecting"); setTimeout(open, 2000); } };
    ws.onerror = () => {};
  };
  open();
  return () => { stopped = true; ws?.close(); };
}
