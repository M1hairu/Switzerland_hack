// Rows of evidence/ONCHAIN.md, built from the local event log.
import { EXPLORER, short, qor } from "./lib.mjs";

/** Table rows, oldest first. `chainTimes` maps tx hash → ISO block time (from the chain); a tx row
 *  with no chain time falls back to the time the event was logged and is marked "(logged)". */
export function evidenceRows(evs, chainTimes = {}) {
  // The chain's block time is the truth: some rows were back-filled into the log with placeholder
  // times (:00.000Z) that do not match when the tx landed. Compare as instants, not as strings.
  const at = (e) => {
    const fromChain = e.hash ? chainTimes[e.hash] : undefined;
    const iso = fromChain || e.t;
    return { iso, ms: Date.parse(iso), logged: Boolean(e.hash) && !fromChain };
  };
  const sorted = evs.map((e, i) => ({ e, i, ...at(e) }))
    .sort((a, b) => a.ms - b.ms || a.i - b.i);
  const rows = [];
  for (const { e, iso, logged } of sorted) {
    const when = iso.slice(0, 16).replace("T", " ") + (logged ? " (logged)" : "");
    if (e.kind === "tx" && e.hash) rows.push(`| ${when} | ${e.what} | [${e.hash.slice(0, 10)}…](${EXPLORER}${e.hash}) |`);
    if (e.kind === "evm" && e.hash) rows.push(`| ${when} | EVM: ${e.what}${e.gas ? ` (gas ${e.gas})` : ""} | \`${e.hash}\` (no EVM explorer) |`);
    if (e.kind === "qday") rows.push(`| ${when} | Q-Day drill: ${e.results.map((r) => `${r.what}: ${r.refused ? "refused" : "ACCEPTED"}`).join("; ")}; balance untouched: ${e.balanceUntouched} | – |`);
    if (e.kind === "fraud-upheld") rows.push(`| ${when} | **chain rejects wrong root of batch ${e.index}** ${e.height - e.submittedAt} block(s) after submission; challenger ${short(e.challenger)} (an independent testnet watchtower); operator bond slashed 1,000 QOR; our replay agreed | [${e.hash.slice(0, 10)}…](${EXPLORER}${e.hash}) |`);
    if (e.kind === "challenge") rows.push(e.by ? `| ${when} | our challenge on batch ${e.index} not sent: ${e.by} had already proved it wrong | – |` : `| ${when} | watchtower challenge on batch ${e.index} (reward ${qor(e.reward)}) | – |`);
  }
  return rows;
}

/** Block time (ISO) of each tx hash, read-only from the chain: REST for native txs, EVM RPC for 0x… ones.
 *  A hash that cannot be resolved is simply absent (the row then uses its logged time). */
export async function fetchChainTimes(hashes, { rest, evm }) {
  const out = {};
  await Promise.all([...new Set(hashes)].map(async (h) => {
    try {
      if (h.startsWith("0x")) out[h] = await evm(h);
      else {
        const j = await (await fetch(`${rest}/cosmos/tx/v1beta1/txs/${h}`, { signal: AbortSignal.timeout(15000) })).json();
        if (j.tx_response?.timestamp) out[h] = j.tx_response.timestamp;
      }
    } catch { /* offline or pruned: fall back to the logged time */ }
  }));
  return out;
}
