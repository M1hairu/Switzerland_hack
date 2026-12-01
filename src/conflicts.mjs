// Invoice / payment-ref conflict ledger: the same payer must not reuse a ref on two executed payments.

/**
 * @param {{ pairs: { i: number, poster: string, txBytes: Uint8Array }[] }} pairing
 * @param {(pair: any) => { payer?: string, ref?: string, amount?: string } | null} openBody  returns opened body or null
 * @param {{ seq: number }[]} [entries]
 * @returns {{ level: "bad", code: string, message: string, seq?: number, ref?: string, payer?: string }[]}
 */
export function invoiceConflicts(pairing, openBody, entries = []) {
  const byKey = new Map(); // payer|ref → first seq
  const out = [];
  for (const p of pairing.pairs ?? []) {
    let body;
    try { body = openBody(p); } catch { continue; }
    if (!body) continue;
    const ref = String(body.ref ?? "").trim();
    if (!ref) continue;
    const payer = String(body.payer ?? p.poster ?? "");
    const key = `${payer}\0${ref}`;
    const seq = entries[p.i]?.seq;
    if (byKey.has(key)) {
      out.push({
        level: "bad",
        code: "ref-reuse",
        message: `payer ${payer} reused ref "${ref}" (first at #${byKey.get(key)}, again at #${seq ?? "?"})`,
        seq,
        ref,
        payer,
        firstSeq: byKey.get(key),
      });
    } else {
      byKey.set(key, seq ?? p.i);
    }
  }
  return out;
}
