// A credit note names an earlier payment and an amount (#80). Pure: no I/O.
//
// The payment seq must exist, the note's own seq (when it has one) must be a different
// seq, and the amount must be a positive bigint no larger than that payment.
// Several notes are judged one by one against the original. They may sum past it:
// only a note that is itself over the original is refused for that reason, and every
// note in a group whose sum is over the original carries a warning.

const EXCEEDS = "exceeds original";
const MISSING = "missing seq";
const POSITIVE = "amount must be positive";
const BIGINT = "amount must be a bigint";
const DIFFERENT = "original must be a different seq";
const SUM = "sum exceeds original";

/** Non-negative seq as a decimal string, or null when it cannot name a payment. */
function seqKey(s) {
  if (typeof s === "bigint") return s >= 0n ? s.toString() : null;
  if (typeof s === "number" && Number.isSafeInteger(s) && s >= 0) return String(s);
  return null;
}

function findPayment(payments, key) {
  if (!Array.isArray(payments)) return undefined;
  for (const p of payments) {
    if (p && seqKey(p.seq) === key) return p;
  }
  return undefined;
}

/** True when the note carries its own seq and that seq is the one it names. */
function sameSeq(note, originalKey) {
  if (!note || note.seq == null) return false;
  const own = seqKey(note.seq);
  return own != null && own === originalKey;
}

/** A positive credit aimed at a real, different seq. These are what the sum counts. */
function countsTowardSum(note) {
  if (!note || typeof note.amountUqor !== "bigint" || note.amountUqor <= 0n) return false;
  const key = seqKey(note.originalSeq);
  if (key == null || sameSeq(note, key)) return false;
  return true;
}

function judge(note, payments) {
  const amount = note?.amountUqor;
  if (typeof amount !== "bigint") return { ok: false, reason: BIGINT };
  if (amount <= 0n) return { ok: false, reason: POSITIVE };
  const originalKey = seqKey(note.originalSeq);
  if (originalKey == null) return { ok: false, reason: MISSING };
  if (sameSeq(note, originalKey)) return { ok: false, reason: DIFFERENT };
  const payment = findPayment(payments, originalKey);
  if (!payment || typeof payment.amountUqor !== "bigint") return { ok: false, reason: MISSING };
  if (amount > payment.amountUqor) return { ok: false, reason: EXCEEDS };
  return { ok: true };
}

/**
 * @param {object} input
 * @param {{ seq?: bigint|number, originalSeq: bigint|number, amountUqor: bigint }} [input.note]
 *   one credit note. Returns one result.
 * @param {{ seq?: bigint|number, originalSeq: bigint|number, amountUqor: bigint }[]} [input.notes]
 *   several notes, checked independently. Returns an array of results.
 * @param {{ seq: bigint|number, amountUqor: bigint }[]} input.payments
 * @returns {{ ok: boolean, reason?: string, warning?: string }
 *   | { ok: boolean, reason?: string, warning?: string }[]}
 */
export function checkCredit({ note, notes, payments } = {}) {
  if (note != null && notes != null) throw new Error("pass note or notes, not both");
  const many = notes != null;
  if (many && !Array.isArray(notes)) throw new Error("notes must be an array");
  if (!many && (note == null || typeof note !== "object")) throw new Error("note is required");
  const list = many ? notes : [note];

  const sums = new Map();
  const counts = new Map();
  for (const n of list) {
    if (!countsTowardSum(n)) continue;
    const key = seqKey(n.originalSeq);
    sums.set(key, (sums.get(key) ?? 0n) + n.amountUqor);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const results = list.map((n) => {
    const result = judge(n, payments);
    const key = n && seqKey(n.originalSeq);
    if (key == null || sameSeq(n, key)) return result;
    const payment = findPayment(payments, key);
    if (!payment || typeof payment.amountUqor !== "bigint") return result;
    const count = counts.get(key) ?? 0;
    const sum = sums.get(key) ?? 0n;
    if (count >= 2 && sum > payment.amountUqor) return { ...result, warning: SUM };
    return result;
  });
  return many ? results : results[0];
}
