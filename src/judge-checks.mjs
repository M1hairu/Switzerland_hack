// Pure helpers for scripts/judge.mjs: what kind of evidence each check rests on, and how it is reported.
// A "file" check reads local .md/.json only; it can say "file present", never PASS.

export const CHECK_KINDS = { 1: "chain", 2: "chain", 3: "chain", 4: "file", 5: "chain", 6: "file" };

export function label(r) {
  if (!r.pass) return "FAIL";
  if (r.skipped) return "skipped (offline)";
  return r.kind === "file" ? "file present" : "PASS";
}

export function summarize(results) {
  const part = (kind, okWord) => {
    const rs = results.filter((r) => r.kind === kind);
    const ok = rs.filter((r) => r.pass && !r.skipped).length;
    const skipped = rs.filter((r) => r.pass && r.skipped).length;
    const fail = rs.filter((r) => !r.pass).length;
    return `${kind}: ${ok} ${okWord}${kind === "chain" ? `, ${skipped} skipped (offline)` : ""}, ${fail} FAIL`;
  };
  const skipped = results.some((r) => r.pass && r.skipped);
  return `${part("chain", "PASS")} | ${part("file", "present")}${skipped ? ` | NOT VERIFIED: chain checks skipped offline (exit ${exitCode(results)})` : ""}`;
}

// A chain check that failed while the transport was failing was not decided: skipped, not FAIL.
export function transportSkip(r, transportFailed) {
  if (r.pass || r.kind !== "chain" || !transportFailed) return r;
  return { ...r, pass: true, skipped: true, detail: "chain unreachable; not checked" };
}

// 1 = a check failed; 3 = nothing failed but a chain check was skipped offline; 0 = clean.
export function exitCode(results) {
  if (results.some((r) => !r.pass)) return 1;
  return results.some((r) => r.skipped) ? 3 : 0;
}

// The tx hash on the ONCHAIN.md row "… withdraws #<index> …(…/tx/<HASH>)".
export function findWithdrawalTx(md, index = 0) {
  const re = new RegExp(`withdraws #${index}\\b[^\\n]*?/tx/([0-9A-Fa-f]{64})`);
  return md.match(re)?.[1] ?? null;
}

// Read-only REST: the tx must exist and have succeeded. A network error means offline, not failure.
export async function readWithdrawalTx(hash, { fetch: f = fetch, base, rollupId, index = 0 }) {
  let res;
  try { res = await f(`${base}/cosmos/tx/v1beta1/txs/${hash}`); } catch { return { skipped: true }; }
  if (!res.ok) throw new Error(`withdrawal tx ${hash.slice(0, 10)}… not on chain (HTTP ${res.status})`);
  const body = await res.json();
  const t = body.tx_response;
  if (!t) throw new Error("no tx_response");
  if (Number(t.code) !== 0) throw new Error(`withdrawal tx failed on chain (code ${t.code})`);
  const msgs = (body.tx?.body?.messages ?? []).filter((m) => m["@type"] === "/qorechain.rdk.v1.MsgExecuteWithdrawal");
  if (!msgs.length) throw new Error("tx has no /qorechain.rdk.v1.MsgExecuteWithdrawal message");
  const own = msgs.filter((m) => m.rollup_id === rollupId);
  if (!own.length) throw new Error(`MsgExecuteWithdrawal is for another rollup than ${rollupId}`);
  if (!own.some((m) => String(m.withdrawal_index) === String(index))) throw new Error(`no MsgExecuteWithdrawal with withdrawal_index ${index}`);
  return { height: Number(t.height), hash: t.txhash };
}
