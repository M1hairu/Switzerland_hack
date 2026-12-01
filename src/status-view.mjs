// The "L2 balances" section of `bergwacht status`, built from the replayed ledger alone:
// every account is listed whether or not this machine holds its keys. Pure; no I/O.

const hex = (b) => Buffer.from(b).toString("hex");
const short = (h) => (h && h.length > 20 ? `${h.slice(0, 8)}…${h.slice(-8)}` : h);

/**
 * @param {{ accounts: {id:Uint8Array,balance:bigint,nonce:bigint}[], links: Map<string,string>,
 *   locals: {role:string,accountId:string,address:string}[],
 *   qor:(v:bigint)=>string, linked:(s:string)=>string, unlinked:(s:string)=>string }} o
 * @returns {string[]} balance lines, or exactly one line saying why there are none
 */
export function balanceLines({ accounts, links, locals, qor, linked, unlinked }) {
  const byId = new Map(accounts.map((a) => [hex(a.id), a]));
  const rows = [];
  for (const l of locals) {
    const a = byId.get(l.accountId);
    if (!a) continue;
    byId.delete(l.accountId);
    const ok = links.get(l.accountId) === l.address;
    rows.push(`    ${l.role.padEnd(6)} ${qor(a.balance).padStart(14)}  nonce ${a.nonce}  ${ok ? linked("wallet linked") : unlinked("not linked: bergwacht link")}`);
  }
  for (const [id, a] of byId) {
    const w = links.get(id);
    rows.push(`    ${short(id).padEnd(6)} ${qor(a.balance).padStart(14)}  nonce ${a.nonce}  ${w ? `wallet ${short(w)}` : "no wallet linked"}`);
  }
  return rows.length ? rows : ["    no L2 accounts in the replayed ledger yet (nothing deposited or paid)"];
}
