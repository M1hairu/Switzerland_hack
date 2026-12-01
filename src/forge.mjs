// Settlement-receipt forgery matrix for the dashboard / demo: each case flips one field
// and names the check that must refuse it. Offline shape only — live verify uses verifyReceiptDurable.

/** @typedef {{ id: string, label: string, mutate: (r: object) => object, expectFail: string }} ForgeCase */

/** @type {ForgeCase[]} */
export const FORGERIES = [
  {
    id: "stateRoot",
    label: "flip one hex digit of stateRoot",
    mutate: (r) => ({ ...r, stateRoot: flipHex(r.stateRoot) }),
    expectFail: "stateRoot",
  },
  {
    id: "batchIndex",
    label: "relabel batchIndex",
    mutate: (r) => ({ ...r, batchIndex: Number(r.batchIndex) + 1 }),
    expectFail: "batch",
  },
  {
    id: "rollupId",
    label: "swap rollupId",
    mutate: (r) => ({ ...r, rollupId: `${r.rollupId}-forged` }),
    expectFail: "rollup",
  },
  {
    id: "chainId",
    label: "swap chainId",
    mutate: (r) => ({ ...r, chainId: "qorechain-forged" }),
    expectFail: "chain",
  },
  {
    id: "signature",
    label: "flip one byte of creator signature",
    mutate: (r) => {
      const sig = r.signature ?? r.anchorSignature ?? r.creatorSignature;
      if (!sig) return { ...r, signature: "00".repeat(32) };
      return { ...r, signature: flipHex(sig), anchorSignature: r.anchorSignature ? flipHex(r.anchorSignature) : undefined };
    },
    expectFail: "signature",
  },
];

function flipHex(h) {
  const s = String(h).replace(/^0x/, "");
  if (s.length < 2) return `0x${s}1`;
  const last = s.slice(-1);
  const flipped = last === "0" ? "1" : "0";
  return (String(h).startsWith("0x") ? "0x" : "") + s.slice(0, -1) + flipped;
}

/**
 * Apply every forgery to a receipt-shaped object (no chain).
 * @returns {{ id: string, label: string, expectFail: string, changed: boolean }[]}
 */
export function runForgeMatrix(receipt) {
  return FORGERIES.map((f) => {
    const forged = f.mutate(structuredClone(receipt));
    return {
      id: f.id,
      label: f.label,
      expectFail: f.expectFail,
      changed: JSON.stringify(forged) !== JSON.stringify(receipt),
      forged,
    };
  });
}
