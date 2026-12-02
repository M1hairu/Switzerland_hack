// Claimed inclusion order. True only for a strictly increasing run of integers
// with step 1 (empty and a single integer included). A gap, duplicate, or
// reorder is false. A non-integer throws. This checks the shape of a claimed
// list; it does not read the chain or a from/to batch range.

export function inOrder(seqs) {
  if (!Array.isArray(seqs)) throw new TypeError("inOrder expects an array");
  for (let i = 0; i < seqs.length; i++) {
    const n = seqs[i];
    if (!Number.isInteger(n)) throw new TypeError("inOrder expects an integer");
    if (i > 0 && n !== seqs[i - 1] + 1) return false;
  }
  return true;
}
