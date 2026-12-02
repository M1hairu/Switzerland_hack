// A batch may claim only the next contiguous inbox range: fromSeq+1 .. toSeq,
// each sequence once, in order. An empty range (fromSeq === toSeq) needs an
// empty list. Checked locally, before submit. No chain calls.

function integer(v, label) {
  if (typeof v !== "number" || !Number.isInteger(v)) {
    throw new Error(`batch plan refused: ${label} is not an integer`);
  }
  return v;
}

/**
 * @param {{ fromSeq: number, toSeq: number, included: number[] }} plan
 * @returns {{ ok: true, fromSeq: number, toSeq: number, included: number[] }}
 */
export function checkPlan({ fromSeq, toSeq, included } = {}) {
  const from = integer(fromSeq, "fromSeq");
  const to = integer(toSeq, "toSeq");
  if (!Array.isArray(included)) throw new Error("batch plan refused: included must be a list");
  if (to < from) throw new Error(`batch plan refused: toSeq ${to} is before fromSeq ${from}`);

  const seqs = included.map((v, i) => integer(v, `included[${i}]`));
  const seen = new Set();
  for (let i = 0; i < seqs.length; i++) {
    const s = seqs[i];
    if (seen.has(s)) throw new Error(`batch plan refused: repeat of sequence ${s}`);
    seen.add(s);
    if (i > 0 && s < seqs[i - 1]) throw new Error(`batch plan refused: reversal at ${s} after ${seqs[i - 1]}`);
  }

  const expectedLen = to - from;
  if (seqs.length < expectedLen) {
    throw new Error(`batch plan refused: gap, expected ${expectedLen} sequences (${from + 1}..${to}) but got ${seqs.length}`);
  }
  if (seqs.length > expectedLen) {
    throw new Error(`batch plan refused: extra sequences, expected ${expectedLen} (${from + 1}..${to}) but got ${seqs.length}`);
  }
  for (let i = 0; i < seqs.length; i++) {
    const want = from + 1 + i;
    if (seqs[i] !== want) throw new Error(`batch plan refused: gap, expected sequence ${want} but got ${seqs[i]}`);
  }
  return { ok: true, fromSeq: from, toSeq: to, included: seqs.slice() };
}
