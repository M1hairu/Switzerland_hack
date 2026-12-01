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
  CHAIN, EXPLORER, rest, ROLES, USERS, hasAccount, loadAccount, kemKeys, kemKeyring, l2Keys, l2Owner, state, rollupId,
  LOG_FILE, bytesToHex,
} from "./lib.mjs";
import { Replayer, isRejected } from "./watchtower.mjs";
import { replayDetailed, isLinkPost, QledgerLedger } from "./replay.mjs";
import { parseInstructionPost, openInstruction, pairInstructions, l2TxHash } from "./sealed.mjs";
import { entriesBetween } from "./inbox.mjs";
import { publicInbox } from "./public-inbox.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT ?? 8787);
const addr = (r) => (hasAccount(r) ? loadAccount(r).address : null);

// Inbox bytes are immutable once posted: cache by sequence.
const sinceSeq = () => Number(state.sinceSeq ?? 0);
const replayers = new Map();
const replayer = (id) => {
  if (!replayers.has(id)) replayers.set(id, new Replayer(id, { ours: new Set(ROLES.filter(hasAccount).map((r) => loadAccount(r).address)) }));
  return replayers.get(id);
};

/**
 * One shared, awaited sync per replayer for the dashboard: concurrent requests join the sync in
 * flight (no duplicates), and a failed or stuck sync still answers with the last-known verdicts
 * plus `syncError`, so the page never hangs.
 */
export function verdictView(rep, { timeoutMs = 30000 } = {}) {
  let inflight = null;
  const run = () => {
    let timer;
    const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`sync timed out after ${timeoutMs}ms`)), timeoutMs); });
    return Promise.race([rep.sync(), timeout]).then(() => null, (e) => String(e.message ?? e)).finally(() => clearTimeout(timer));
  };
  return async () => {
    inflight ??= run().finally(() => { inflight = null; });
    const syncError = await inflight;
    return { verdicts: rep.verdicts, final: rep.final, ready: Boolean(rep.tip), syncError };
  };
}
/**
 * Verified flag for one listed batch. A fresh verdict wins. Otherwise a non-rejected batch at or
 * before the saved snapshot counts as verified "by snapshot": the snapshot only advances past a
 * batch our replay matched (watchtower.mjs, `canAdvance`), so it was checked in an earlier session.
 */
export function batchVerified(b, { verdicts, final }) {
  const v = verdicts.get(`${b.batchIndex}@${b.submittedAt}`);
  if (v) return v.rejected || v.valid === undefined ? { verified: null, verifiedBy: null } : { verified: v.valid, verifiedBy: "replay" };
  if (!isRejected(b.status) && b.submittedAt <= final.lastSubmittedAt) return { verified: true, verifiedBy: "snapshot" };
  return { verified: null, verifiedBy: null };
}
const views = new Map();
const viewOf = (id) => { if (!views.has(id)) views.set(id, verdictView(replayer(id))); return views.get(id); };

/** Readable shape of a `qday` event: each attempt, refused or accepted, the chain's reason. */
export function qdayView(e) {
  const attempts = (Array.isArray(e.results) ? e.results : []).map((r) => ({ what: r.what, verdict: r.refused ? "refused" : "ACCEPTED", reason: r.reason ?? null }));
  return { attempts, allRefused: attempts.length > 0 && attempts.every((a) => a.verdict === "refused"), balanceUntouched: e.balanceUntouched === true };
}
export const eventView = (e) => (e.kind === "qday" ? { ...e, qday: qdayView(e) } : e);

/** Network board snapshot (evidence/network-board.json) with a state per row. Reads nothing live. */
export function boardView(raw) {
  const rows = (raw.rows ?? []).map((r) => {
    const pruned = /history pruned/.test(r.note ?? "");
    const state = pruned ? "pruned" : r.note ? "skipped" : r.fraud > 0 || r.ok === false ? "fraud" : "verified";
    return { rollup: r.rollup, state, pruned, noBatches: !r.note && r.batches === 0, note: r.note ?? null, posts: r.posts ?? null, lag: r.lag ?? null, batches: r.batches ?? null, verified: r.verified ?? null, fraud: r.fraud ?? null, lastBatchAgo: r.lastBatchAgo ?? null };
  });
  const sum = (k) => rows.reduce((n, r) => n + (r[k] ?? 0), 0);
  return { at: raw.at ?? null, height: raw.height ?? null, ids: raw.ids ?? null, rows, totals: { rollups: rows.length, reexecuted: rows.filter((r) => r.state === "verified" || r.state === "fraud").length, rootsChecked: rows.filter((r) => (r.state === "verified" || r.state === "fraud") && !r.noBatches).length, pruned: rows.filter((r) => r.pruned).length, skipped: rows.filter((r) => r.state === "skipped").length, verified: sum("verified"), fraud: sum("fraud") } };
}
const BOARD_FILE = path.join(ROOT, "evidence", "network-board.json");
export function boardResponse(file = BOARD_FILE) {
  if (!existsSync(file)) return { code: 404, body: { error: "no evidence/network-board.json yet: run `bergwacht board`" } };
  try { return { code: 200, body: boardView(JSON.parse(readFileSync(file, "utf8"))) }; }
  catch (e) { return { code: 500, body: { error: `network-board.json unreadable: ${e.message}` } }; }
}

function readEvents(n = 60) {
  if (!existsSync(LOG_FILE())) return [];
  const lines = readFileSync(LOG_FILE(), "utf8").trim().split("\n").filter(Boolean);
  return lines.slice(-n).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).map(eventView).reverse();
}

function who(address) {
  for (const r of ROLES) if (addr(r) === address) return r;
  return null;
}

async function overview() {
  const id = rollupId();
  const [r, params, inbox, batches] = await Promise.all([rest.getRollup(id), rest.getParams(), rest.getInbox(id), rest.listBatches(id)]);
  const bond = await rest.getSubmitterBond(id, r.creator).catch(() => ({ amount: "0", pending: 0 }));
  const view = await viewOf(id)();
  const { syncError } = view;
  // No state to build on and the sync failed or timed out: preview() would queue behind it. Answer now.
  if (!view.ready) throw Object.assign(new Error(`replay not ready: ${syncError ?? "no state yet"}`), { status: 503, syncError });
  const pv = await replayer(id).preview();
  const accounts = USERS.filter(hasAccount).map((u) => {
    const k = l2Keys(u);
    const a = pv.ledger.get(k.accountId);
    return { owner: u, id: bytesToHex(k.accountId), balance: String(a.balance), nonce: String(a.nonce), linked: pv.links.get(bytesToHex(k.accountId)) === loadAccount(u).address };
  });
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
    shared: Boolean(state.shared), sinceSeq: sinceSeq(),
    batches: batches.filter((b) => b.inboxEnd > sinceSeq()).sort((x, y) => x.submittedAt - y.submittedAt).slice(-30).map((b) => {
      return { index: b.batchIndex, status: b.status, root: b.stateRoot, posts: b.txCount, submittedAt: b.submittedAt, finalizedAt: b.finalizedAt, inboxStart: b.inboxStart, inboxEnd: b.inboxEnd, ...batchVerified(b, view) };
    }),
    syncError, accounts, parties, events: readEvents(),
  };
}

/** Rows for /api/inbox. Only the auditor view may carry an opened body. */
export function inboxRows(view, rows) {
  if (view !== "auditor") return publicInbox(rows);
  return rows;
}

async function inboxView(view) {
  const id = rollupId();
  const inbox = await rest.getInbox(id);
  const entries = await entriesBetween(id, sinceSeq(), inbox.headSequence);
  const ctx = replayDetailed({ chainId: CHAIN, rollupId: id }, new QledgerLedger(), entries);
  const { pairs, unbound, bareTxs } = pairInstructions(entries, { executed: ctx.executed, links: ctx.links });
  const pairAt = new Map(pairs.map((p) => [p.i, p]));
  const pairedTx = new Set(pairs.map((p) => p.i + 1));
  const unboundAt = new Map(unbound.map((u) => [u.i, u.reason]));
  const bareAt = new Set(bareTxs.map((b) => b.i));
  const auditor = view === "auditor" && hasAccount("auditor") ? { member: addr("auditor"), ring: kemKeyring("auditor") } : null;
  const rows = entries.map((e, i) => {
    const base = { seq: e.seq, height: Number(e.height), poster: e.poster, posterRole: who(e.poster.replace(/^deposit:/, "")), size: e.payload.length, settled: e.seq <= inbox.consumedSequence };
    if (e.poster.startsWith("deposit:")) return { ...base, type: "deposit" };
    if (isLinkPost(e.payload)) return { ...base, type: "link", linked: [...ctx.links.entries()].some(([, w]) => w === e.poster) };
    const s = parseInstructionPost(e.payload);
    if (s) {
      const row = { ...base, type: "sealed", txHash: bytesToHex(s.txHash), recipients: s.members.map((m) => who(m) ?? m), tail: bytesToHex(e.payload.slice(-48)), bound: pairAt.has(i), unboundReason: unboundAt.get(i) ?? null };
      if (auditor) {
        try {
          const p = pairAt.get(i);
          let o, err;
          for (const kp of auditor.ring) {
            try { o = openInstruction({ chainId: CHAIN, rollupId: id, post: s, member: auditor.member, decapsulationKey: kp.secretKey, txBytes: p?.txBytes }); break; } catch (e) { err = e; }
          }
          if (!o) throw err;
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
        from: l2Owner(senderId(t)) ?? null, sealed: pairedTx.has(i), bare: bareAt.has(i), executed: ctx.executed[i] };
    }
    return { ...base, type: "other" };
  });
  return { view, head: inbox.headSequence, consumed: inbox.consumedSequence, rows: inboxRows(view, rows.reverse()), coverage: { sealed: pairs.length, bare: bareTxs.length, unbound: unbound.length } };
}

/** The sender's L2 account id, derived from its ML-DSA-44 public key. */
const senderId = (t) => bytesToHex(qledgerAccountId(t.publicKey, t.scheme));

const json = (res, code, body) => {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  try {
    if (url.pathname === "/api/overview") return json(res, 200, await overview());
    if (url.pathname === "/api/board") { const r = boardResponse(); return json(res, r.code, r.body); }
    if (url.pathname === "/api/inbox") return json(res, 200, await inboxView(url.searchParams.get("view") === "auditor" ? "auditor" : "public"));
    if (url.pathname === "/" || url.pathname === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(readFileSync(path.join(ROOT, "web", "index.html")));
    }
    res.writeHead(404).end("not found");
  } catch (e) {
    json(res, e.status ?? 500, { error: e.message, syncError: e.syncError });
  }
}).listen(PORT, "127.0.0.1", () => console.log(`Bergwacht dashboard: http://127.0.0.1:${PORT}`));
