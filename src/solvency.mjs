// Solvency invariant: what the rollup still holds of user deposits must cover everything it owes.
//
//   escrow  ≥  Σ L2 balances  +  Σ withdrawals created and not yet paid out
//
// `escrow` is the chain's `deposit_pool` of the rollup (uqor deposited and not withdrawn). A paid
// withdrawal has left the escrow, so it is no longer a liability; counting it again would show a
// breach that is not there. A breach without any fraud proof means the operator's state, the
// withdrawals or the escrow itself went wrong; it is an alarm either way.

import { QLEDGER_WITHDRAWAL_COUNTER_ID } from "@qorechain/rdk";

const big = (x) => BigInt(x);
const hex = (id) => (typeof id === "string" ? id : Buffer.from(id).toString("hex"));
const COUNTER = hex(QLEDGER_WITHDRAWAL_COUNTER_ID);

/**
 * @param {{ escrow: bigint|string,
 *           accounts: Array<{balance: bigint|string}>,
 *           withdrawals: Array<{index: string|number|bigint, amount: bigint|string}>,
 *           paid: Set<string> }} p
 * @returns {{ ok: boolean, escrow: bigint, balances: bigint, unpaid: bigint, liabilities: bigint, margin: bigint }}
 *   `margin` = escrow − liabilities; negative means short by that many uqor.
 */
export function checkSolvency({ escrow, accounts, withdrawals, paid }) {
  // the reserved counter account stores "withdrawals created so far" as its balance: not money
  const balances = accounts.filter((a) => hex(a.id) !== COUNTER).reduce((s, a) => s + big(a.balance), 0n);
  const unpaid = withdrawals.filter((w) => !paid.has(String(w.index))).reduce((s, w) => s + big(w.amount), 0n);
  const liabilities = balances + unpaid;
  const margin = big(escrow) - liabilities;
  return { ok: margin >= 0n, escrow: big(escrow), balances, unpaid, liabilities, margin };
}

/** `solvency: escrow X ≥ liabilities Y` or a breach line; `fmt` turns uqor into text. */
export function solvencyLine(s, fmt = String) {
  if (s.unknown) return "solvency: unknown (this node does not report the rollup's deposit_pool)";
  const detail = `balances ${fmt(s.balances)} + unpaid withdrawals ${fmt(s.unpaid)}`;
  return s.ok
    ? `solvency: escrow ${fmt(s.escrow)} ≥ liabilities ${fmt(s.liabilities)} (${detail})`
    : `SOLVENCY BREACH: escrow ${fmt(s.escrow)} < liabilities ${fmt(s.liabilities)}, short by ${fmt(-s.margin)} (${detail})`;
}

const ROLLUP_PATH = (id) => `/qorechain/rdk/v1/rollup/${encodeURIComponent(id)}`;
/**
 * The rollup's escrow of user deposits: the chain's `deposit_pool`, in uqor, read raw. Not
 * `escrow_balance`, which is the stake-side pool. Null when the node does not report it.
 */
export async function depositPool(rest, rollupId) {
  const body = await rest.get(ROLLUP_PATH(rollupId));
  const raw = body.rollup ?? body;
  const v = raw.deposit_pool ?? raw.depositPool;
  return v === undefined || v === null || v === "" ? null : String(v);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Read the chain and our replay, then check. The replay is the state after every post the chain
 * has seen (`preview`), so deposits and exits not yet in a batch count on both sides.
 *
 * The three reads (rollup, inbox/preview, withdrawal events) can land at different heights, so a
 * deposit or exit in between would flash a false breach. A failed check is therefore repeated
 * after `waitMs` (about two blocks) with everything re-read; only a second failure is reported.
 * `deposit_pool` is read raw: the SDK maps a missing field to "0", which must not look like a drain;
 * a node that does not report it gives `{ unknown: true }`.
 * @param {{ get: Function }} rest  @param {Function} paidOut async (rest, id) → Set of paid indices
 * @param {{ sync: Function, preview: Function }} replayer
 * @param {{ waitMs?: number, wait?: (ms:number)=>Promise<void> }} [opts]
 */
export async function rollupSolvency(rest, replayer, rollupId, paidOut, { waitMs = 4000, wait = sleep } = {}) {
  const once = async (fresh) => {
    const tip = fresh || !replayer.tip ? await replayer.sync() : replayer.tip;
    const [escrow, pv, paid] = await Promise.all([depositPool(rest, rollupId), replayer.preview(), paidOut(rest, rollupId)]);
    if (escrow === null) return { unknown: true, ok: true };
    const withdrawals = [...Object.values(tip.withdrawals).flat(), ...pv.withdrawals];
    return checkSolvency({ escrow, accounts: pv.ledger.accounts(), withdrawals, paid });
  };
  const first = await once(false);
  if (first.ok) return first;
  await wait(waitMs);
  return once(true);
}
