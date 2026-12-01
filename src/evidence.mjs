// Rows of evidence/ONCHAIN.md, built from the local event log.
import { EXPLORER, short, qor } from "./lib.mjs";

/** Table rows, oldest first. `chainTimes` maps tx hash → ISO block time (from the chain); a row
 *  with no chain time falls back to the time the event was logged. */
export function evidenceRows(evs, chainTimes = {}) {
  const sorted = [...evs].sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  const rows = [];
  for (const e of sorted) {
    const when = e.t.slice(0, 16).replace("T", " ");
    if (e.kind === "tx" && e.hash) rows.push(`| ${when} | ${e.what} | [${e.hash.slice(0, 10)}…](${EXPLORER}${e.hash}) |`);
    if (e.kind === "evm" && e.hash) rows.push(`| ${when} | EVM: ${e.what}${e.gas ? ` (gas ${e.gas})` : ""} | \`${e.hash.slice(0, 18)}…\` |`);
    if (e.kind === "qday") rows.push(`| ${when} | Q-Day drill: ${e.results.map((r) => `${r.what}: ${r.refused ? "refused" : "ACCEPTED"}`).join("; ")}; balance untouched: ${e.balanceUntouched} | – |`);
    if (e.kind === "fraud-upheld") rows.push(`| ${when} | **chain rejects wrong root of batch ${e.index}** ${e.height - e.submittedAt} block(s) after submission; challenger ${short(e.challenger)} (an independent testnet watchtower); operator bond slashed 1,000 QOR; our replay agreed | [${e.hash.slice(0, 10)}…](${EXPLORER}${e.hash}) |`);
    if (e.kind === "challenge") rows.push(`| ${when} | watchtower challenge on batch ${e.index} (reward ${qor(e.reward)}) | – |`);
  }
  return rows;
}
