// Bergwacht dashboard: a local, read-only view of the rollup for operators and auditors.
// Binds to 127.0.0.1 only: in auditor view it decrypts with the auditor's key from ~/.config/bergwacht.
//
//   node src/server.mjs            → http://127.0.0.1:8787

import http from "node:http";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decodeQledgerTx, kemKeyFingerprint, qledgerAccountId } from "@qorechain/rdk";
import {
  CHAIN, EXPLORER, rest, ROLES, USERS, hasAccount, loadAccount, kemKeys, l2Keys, l2Owner, state, rollupId,
  honestTip, LOG_FILE, bytesToHex,
} from "./lib.mjs";
import { parseInstructionPost, openInstruction, pairInstructions, l2TxHash } from "./sealed.mjs";
import { entriesBetween } from "./inbox.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT ?? 8787);
const addr = (r) => (hasAccount(r) ? loadAccount(r).address : null);

// Inbox bytes are immutable once posted: cache by sequence.
const entryCache = new Map();
async function inboxEntries(id, head) {
  let from = 0;
  for (let s = 1; s <= head; s++) if (entryCache.has(s)) from = s; else break;
  if (from < head) {
    const fresh = await entriesBetween(id, from, head);
    for (const e of fresh) entryCache.set(e.seq, e);
  }
  return [...Array(head).keys()].map((k) => entryCache.get(k + 1)).filter(Boolean);
}

function readEvents(n = 60) {
  if (!existsSync(LOG_FILE())) return [];
  const lines = readFileSync(LOG_FILE(), "utf8").trim().split("\n").filter(Boolean);
  return lines.slice(-n).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).reverse();
}

function who(address) {
  for (const r of ROLES) if (addr(r) === address) return r;
  return null;
}

async function overview() {
  const id = rollupId();
  const [r, params, inbox, batches] = await Promise.all([rest.getRollup(id), rest.getParams(), rest.getInbox(id), rest.listBatches(id)]);
  const bond = await rest.getSubmitterBond(id, r.creator).catch(() => ({ amount: "0", pending: 0 }));
  const tip = honestTip();
  const accounts = (tip?.accounts ?? []).map((a) => ({ owner: l2Owner(a.id) ?? null, id: a.id, balance: a.balance, nonce: a.nonce })).filter((a) => a.owner);
  const parties = [];
  for (const role of ROLES) {
    if (!hasAccount(role)) continue;
    const a = loadAccount(role);
    const kem = ["auditor", ...USERS].includes(role) ? await rest.getKemKey(a.address).catch(() => undefined) : undefined;
    parties.push({
      role, address: a.address,
      balance: await rest.getBalance(a.address).catch(() => "0"),
      kem: kem ? { height: kem.registeredHeight, fp: bytesToHex(kemKeyFingerprint(kem.publicKey)).slice(0, 16), matchesLocal: a.kemSeed ? kem.publicKey.toLowerCase() === bytesToHex(kemKeys(role).publicKey) : null } : null,
      l2: a.l2Seed ? bytesToHex(l2Keys(role).accountId) : null,
    });
  }
  return {
    chain: CHAIN, explorer: EXPLORER, rollupId: id,
    rollup: { status: r.status, settlement: r.settlementMode, creator: r.creator, stake: r.stakeAmount, escrow: r.escrowBalance, window: r.challengeWindowSec ?? 3600 },
    params: { minStake: params.minStakeForRollup, minBond: params.minSubmitterBond },
    bond, inbox: { head: inbox.headSequence, consumed: inbox.consumedSequence },
    batches: batches.map((b) => ({ index: b.batchIndex, status: b.status, root: b.stateRoot, posts: b.txCount, submittedAt: b.submittedAt, finalizedAt: b.finalizedAt, inboxStart: b.inboxStart, inboxEnd: b.inboxEnd, ours: state.batches?.[String(b.batchIndex)] ?? null })),
    accounts, parties, events: readEvents(),
  };
}

async function inboxView(view) {
  const id = rollupId();
  const inbox = await rest.getInbox(id);
  const entries = await inboxEntries(id, inbox.headSequence);
  const { pairs, unbound, bareTxs } = pairInstructions(entries);
  const pairAt = new Map(pairs.map((p) => [p.i, p]));
  const pairedTx = new Set(pairs.map((p) => p.i + 1));
  const unboundAt = new Map(unbound.map((u) => [u.i, u.reason]));
  const bareAt = new Set(bareTxs.map((b) => b.i));
  const auditor = view === "auditor" && hasAccount("auditor") ? { member: addr("auditor"), dk: kemKeys("auditor").secretKey } : null;
  const rows = entries.map((e, i) => {
    const base = { seq: e.seq, height: Number(e.height), poster: e.poster, posterRole: who(e.poster.replace(/^deposit:/, "")), size: e.payload.length, settled: e.seq <= inbox.consumedSequence };
    if (e.poster.startsWith("deposit:")) return { ...base, type: "deposit" };
    const s = parseInstructionPost(e.payload);
    if (s) {
      const row = { ...base, type: "sealed", txHash: bytesToHex(s.txHash), recipients: s.members.map((m) => who(m) ?? m), tail: bytesToHex(e.payload.slice(-48)), bound: pairAt.has(i), unboundReason: unboundAt.get(i) ?? null };
      if (auditor) {
        try {
          const p = pairAt.get(i);
          const o = openInstruction({ chainId: CHAIN, rollupId: id, post: s, member: auditor.member, decapsulationKey: auditor.dk, txBytes: p?.txBytes });
          row.opened = { ...o.body, valid: p ? o.valid : false, checks: o.checks };
        } catch (err) {
          row.openError = String(err.message).slice(0, 120);
        }
      }
      return row;
    }
    const t = decodeQledgerTx(e.payload);
    if (t) {
      return { ...base, type: "l2", txHash: bytesToHex(l2TxHash(e.payload)), amount: String(t.amount), nonce: String(t.nonce),
        kind: t.to ? "transfer" : "withdraw", to: t.to ? bytesToHex(t.to) : t.recipient, toOwner: t.to ? l2Owner(bytesToHex(t.to)) ?? null : who(t.recipient),
        from: l2Owner(senderId(t)) ?? null, sealed: pairedTx.has(i), bare: bareAt.has(i) };
    }
    return { ...base, type: "other" };
  });
  return { view, head: inbox.headSequence, consumed: inbox.consumedSequence, rows: rows.reverse(), coverage: { sealed: pairs.length, bare: bareTxs.length, unbound: unbound.length } };
}

/** The sender's L2 account id, derived from its ML-DSA-44 public key. */
const senderId = (t) => bytesToHex(qledgerAccountId(t.publicKey, t.scheme));

const json = (res, code, body) => {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
};

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  try {
    if (url.pathname === "/api/overview") return json(res, 200, await overview());
    if (url.pathname === "/api/inbox") return json(res, 200, await inboxView(url.searchParams.get("view") === "auditor" ? "auditor" : "public"));
    if (url.pathname === "/" || url.pathname === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(readFileSync(path.join(ROOT, "web", "index.html")));
    }
    res.writeHead(404).end("not found");
  } catch (e) {
    json(res, 500, { error: e.message });
  }
}).listen(PORT, "127.0.0.1", () => console.log(`Bergwacht dashboard: http://127.0.0.1:${PORT}`));
