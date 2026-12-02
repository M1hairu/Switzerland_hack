// The "L2 balances" section of `bergwacht status`, built from the replayed ledger alone:
// every account is listed whether or not this machine holds its keys. Pure; no I/O.

import { QLEDGER_WITHDRAWAL_COUNTER_ID } from "@qorechain/rdk";

const hex = (b) => Buffer.from(b).toString("hex");
const COUNTER = hex(QLEDGER_WITHDRAWAL_COUNTER_ID);
const short = (h) => (h && h.length > 20 ? `${h.slice(0, 8)}…${h.slice(-8)}` : h);

/**
 * The replayed ledger as rows: local roles first (balance 0 when not in the ledger yet), then every
 * other account by id. `wallet`: the QoreChain address linked to the account, if any. No keys needed.
 * @returns {{ id: string, owner: string|null, balance: bigint, nonce: bigint, wallet: string|null, linked: boolean }[]}
 */
export function ledgerRows({ accounts, links, locals = [] }) {
  // the reserved counter account holds "withdrawals so far" as its balance: not money (as in solvency.mjs)
  const byId = new Map(accounts.filter((a) => hex(a.id) !== COUNTER).map((a) => [hex(a.id), a]));
  const rows = [];
  for (const l of locals) {
    const a = byId.get(l.accountId) ?? { balance: 0n, nonce: 0n };
    byId.delete(l.accountId);
    const wallet = links.get(l.accountId) ?? null;
    rows.push({ id: l.accountId, owner: l.role, balance: a.balance, nonce: a.nonce, wallet, linked: wallet === l.address });
  }
  for (const [id, a] of byId) {
    const wallet = links.get(id) ?? null;
    rows.push({ id, owner: null, balance: a.balance, nonce: a.nonce, wallet, linked: Boolean(wallet) });
  }
  return rows;
}

/**
 * @param {{ accounts: {id:Uint8Array,balance:bigint,nonce:bigint}[], links: Map<string,string>,
 *   locals: {role:string,accountId:string,address:string}[],
 *   qor:(v:bigint)=>string, linked:(s:string)=>string, unlinked:(s:string)=>string }} o
 * @returns {string[]} balance lines, or exactly one line saying why there are none
 */
export function balanceLines({ accounts, links, locals, qor, linked, unlinked }) {
  const rows = ledgerRows({ accounts, links, locals }).map((r) => [
    r.owner ?? short(r.id), r, r.owner ? (r.linked ? linked("wallet linked") : unlinked("not linked: bergwacht link")) : r.wallet ? `wallet ${short(r.wallet)}` : "no wallet linked",
  ]);
  const width = Math.max(6, ...rows.map((r) => r[0].length));
  const lines = rows.map(([label, a, note]) => `    ${label.padEnd(width)} ${qor(a.balance).padStart(14)}  nonce ${a.nonce}  ${note}`);
  return lines.length ? lines : ["    no L2 accounts in the replayed ledger yet (nothing deposited or paid)"];
}

/**
 * Which batches `bergwacht status` lists. Own rollup: every batch, 0…N, in submission order (the
 * chain keeps one batch per index, so N+1 lines). Shared host: only the batches that reach our posts
 * (inbox past `sinceSeq`), and of those the last `cap`, since a host may have hundreds.
 * @returns {{ show: object[], hidden: number }} `hidden`: batches of ours left out by the cap
 */
export function statusBatches(all, { shared, sinceSeq = 0, cap = 8 }) {
  const sorted = [...all].sort((x, y) => x.submittedAt - y.submittedAt || x.batchIndex - y.batchIndex);
  if (!shared) return { show: sorted, hidden: 0 };
  const ours = sorted.filter((b) => b.inboxEnd > sinceSeq);
  const show = ours.slice(-cap);
  return { show, hidden: ours.length - show.length };
}
