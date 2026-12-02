// Rows of evidence/ONCHAIN.md, built from the local event log.
import { explorerTx, short, qor } from "./lib.mjs";

// The chain's block time is the truth: some rows were back-filled into the log with placeholder
// times (:00.000Z) that do not match when the tx landed. Compare as instants, not as strings.
function sortedEvents(evs, chainTimes) {
  const at = (e) => {
    const fromChain = e.hash ? chainTimes[e.hash] : undefined;
    const iso = fromChain || e.t;
    return { iso, ms: Date.parse(iso), logged: Boolean(e.hash) && !fromChain };
  };
  return evs.map((e, i) => ({ e, i, ...at(e) })).sort((a, b) => a.ms - b.ms || a.i - b.i);
}

// One table row for an event, or null for events that are not evidence (watch-start, verified, …).
// `extra`: further cells appended after the Tx cell.
// The three challengers that proved our wrong roots wrong; Wicketgate's README lists them (#263).
const WICKETGATE = new Set(["qor1ua2dl0nuf3qxr5yfhr3x9ah5cdh9vw7qczvdj5", "qor1ratyegj6gxuvdaqjzh7f7x2ufs5f5rgmpu79vw", "qor1v5npuskzymj2xsjk7hc5ft3w5c7mtwhyzv8fwp"]);
const challengerLabel = (a) => (WICKETGATE.has(a) ? "Wicketgate's watchtower, not run by us" : "a watchtower not run by us");

function rowOf({ e, iso, logged }, extra = "") {
  const when = iso.slice(0, 16).replace("T", " ") + (logged ? " (logged)" : "");
  if (e.kind === "tx" && e.hash) return `| ${when} | ${e.what} | [${e.hash.slice(0, 10)}…](${explorerTx(e.hash)}) |${extra}`;
  if (e.kind === "evm" && e.hash) return `| ${when} | EVM: ${e.what}${e.gas ? ` (gas ${e.gas})` : ""} | \`${e.hash}\` (no EVM explorer) |${extra}`;
  if (e.kind === "qday") return `| ${when} | Q-Day drill: ${e.results.map((r) => `${r.what}: ${r.refused ? "refused" : "ACCEPTED"}`).join("; ")}; balance untouched: ${e.balanceUntouched} | – |${extra}`;
  if (e.kind === "fraud-upheld") return `| ${when} | **chain rejects wrong root of batch ${e.index}** ${e.height - e.submittedAt} block(s) after submission; challenger ${short(e.challenger)} (${challengerLabel(e.challenger)}); operator bond slashed 1,000 QOR; our replay agreed | [${e.hash.slice(0, 10)}…](${explorerTx(e.hash)}) |${extra}`;
  if (e.kind === "challenge") return (e.by ? `| ${when} | our challenge on batch ${e.index} not sent: ${e.by} had already proved it wrong | – |` : `| ${when} | watchtower challenge on batch ${e.index} (reward ${qor(e.reward)}) | – |`) + extra;
  return null;
}

/** Table rows, oldest first. `chainTimes` maps tx hash → ISO block time (from the chain); a tx row
 *  with no chain time falls back to the time the event was logged and is marked "(logged)". */
export function evidenceRows(evs, chainTimes = {}) {
  return sortedEvents(evs, chainTimes).map((x) => rowOf(x)).filter(Boolean);
}

/** The rollup ids a tx's messages name (`rollup_id`), incl. messages inside an authz MsgExec. A
 *  bank send or key registration names none. `txJson`: the REST /cosmos/tx/v1beta1/txs/<hash> body. */
export function txRollups(txJson) {
  const ids = new Set();
  const walk = (msgs) => { for (const m of msgs ?? []) { if (m?.rollup_id) ids.add(m.rollup_id); walk(m?.msgs); } };
  walk(txJson?.tx?.body?.messages);
  return [...ids].sort();
}

const HEAD = "| When (UTC) | What | Tx | Rollup (on chain) |\n|---|---|---|---|";

/** The Transactions section of ONCHAIN.md: one table with a Rollup column (`rollups`: hash → ids
 *  read from the chain, – when the tx names none, "not read" when it was not fetched). Events before our createRollup tx go under their
 *  own heading, so rows from a run on another rollup never sit under ours. No createRollup in the
 *  log (we joined a shared host) → one table, no sub-heading. */
export function evidenceTables(evs, chainTimes = {}, rollups = {}, rollupId = "<rollup>") {
  // a native tx the chain was not asked about (offline) is "not read", never "–" (names none)
  const cell = (e) => {
    if (e.hash && !e.hash.startsWith("0x") && !(e.hash in rollups)) return " not read |";
    const ids = (e.hash && rollups[e.hash]) || [];
    return ` ${ids.length ? ids.map((r) => `\`${r}\``).join(", ") : "–"} |`;
  };
  const sorted = sortedEvents(evs, chainTimes);
  const rows = (xs) => xs.map((x) => rowOf(x, cell(x.e))).filter(Boolean).join("\n");
  const cut = sorted.findIndex(({ e }) => e.kind === "tx" && e.hash && /^createRollup\b/.test(e.what ?? ""));
  if (cut <= 0) return `${HEAD}\n${rows(sorted)}`;
  const pre = sorted.slice(0, cut);
  const named = [...new Set(pre.flatMap(({ e }) => (e.hash && rollups[e.hash]) || []))].sort();
  const intro = named.length
    ? `Setup and an earlier run, before our rollup existed. The rollup messages in these transactions name ${named.map((r) => `\`${r}\``).join(", ")} (read from the chain, Rollup column); a bank send, key registration or EVM call names none (–).`
    : "Setup before our rollup existed. None of these transactions names a rollup on chain.";
  return `### Before \`${rollupId}\` was created\n\n${intro}\n\n${HEAD}\n${rows(pre)}\n\n### \`${rollupId}\`\n\nFrom its createRollup transaction on.\n\n${HEAD}\n${rows(sorted.slice(cut))}`;
}

/** The whole evidence/ONCHAIN.md. `accounts`: table rows; `tables`: from evidenceTables;
 *  `signedWith`: the hybrid signature's algorithms, named by the caller that signs (bin/bergwacht.mjs). */
export function onchainMarkdown({ rollupId, shared = false, sinceSeq = 0, contract, deployTx, accounts = [], tables = "", signedWith = "classical + ML-DSA-87" }) {
  const id = rollupId ?? "<rollup>";
  return `# On-chain evidence (testnet \`qorechain-diana\`)

Generated by \`bergwacht evidence\` from the local event log, plus hand-added rows. Every native transaction is hybrid-signed
(${signedWith}). Explorer: https://explore.qore.network (Testnet).
${rollupId ? `\nRollup: \`${rollupId}\`${shared ? ` (shared host; our posts start after inbox #${sinceSeq})` : ""}.` : ""}
${contract ? `\nBergwachtSettlement (EVM): \`${contract}\`, deploy tx \`${deployTx}\`.` : ""}

## Accounts

| Role | Address |
|---|---|
${accounts.join("\n")}

## Transactions

${tables}

## Verify yourself

No keys needed: an empty key directory is enough, nothing is signed or sent.

\`\`\`sh
node bin/bergwacht.mjs verify evidence/receipt-*.json         # settlement receipts against the chain
node bin/bergwacht.mjs check-ticket evidence/ticket-*.json    # disclosure tickets against the chain
BERGWACHT_DIR=$(mktemp -d) BERGWACHT_ROLLUP=${id} node bin/bergwacht.mjs status   # re-execute every batch yourself
\`\`\`
`;
}

/** Block time (ISO) of each tx hash, read-only from the chain: REST for native txs, EVM RPC for 0x… ones.
 *  A hash that cannot be resolved is simply absent (the row then uses its logged time).
 *  `rollups` (optional object): filled with hash → txRollups of each native tx. */
export async function fetchChainTimes(hashes, { rest, evm, rollups }) {
  const out = {};
  await Promise.all([...new Set(hashes)].map(async (h) => {
    try {
      if (h.startsWith("0x")) out[h] = await evm(h);
      else {
        const j = await (await fetch(`${rest}/cosmos/tx/v1beta1/txs/${h}`, { signal: AbortSignal.timeout(15000) })).json();
        if (j.tx_response?.timestamp) out[h] = j.tx_response.timestamp;
        if (rollups && j.tx_response) rollups[h] = txRollups(j);
      }
    } catch { /* offline or pruned: fall back to the logged time */ }
  }));
  return out;
}
