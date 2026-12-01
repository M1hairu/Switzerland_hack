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
  CHAIN, EXPLORER, rest, rdk, ROLES, USERS, hasAccount, loadAccount, kemKeys, kemKeyring, l2Keys, l2Owner, state, rollupId,
  LOG_FILE, bytesToHex,
} from "./lib.mjs";
import { Replayer } from "./watchtower.mjs";
import { replayDetailed, isLinkPost, QledgerLedger } from "./replay.mjs";
import { parseInstructionPost, openInstruction, pairInstructions, l2TxHash } from "./sealed.mjs";
import { entriesBetween } from "./inbox.mjs";
import { paymentFinality } from "./finality.mjs";
import { verifyReceiptDurable, withValidityAxis } from "./receipt.mjs";
import { inboxAlerts, alertLevel } from "./alerts.mjs";
import { runForgeMatrix } from "./forge.mjs";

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
      const v = replayer(id).verdicts.get(`${b.batchIndex}@${b.submittedAt}`);
      const verified = v ? (v.rejected ? null : v.valid) : null;
      const validity = v?.rejected ? "unchecked" : v ? (v.valid ? "reexec_ok" : "mismatch") : "unchecked";
      const axis = withValidityAxis({ settlement: b.status, validity });
      return {
        index: b.batchIndex, status: b.status, root: b.stateRoot, posts: b.txCount,
        submittedAt: b.submittedAt, finalizedAt: b.finalizedAt, inboxStart: b.inboxStart, inboxEnd: b.inboxEnd,
        verified, settlement: axis.settlement, validity: axis.validity, scary: axis.scary,
      };
    }),
    accounts, parties, events: readEvents(),
  };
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
      const row = { ...base, type: "sealed", signed: Boolean(s.signed), txHash: bytesToHex(s.txHash), recipients: s.members.map((m) => who(m) ?? m), tail: bytesToHex(e.payload.slice(-48)), bound: pairAt.has(i), unboundReason: unboundAt.get(i) ?? null };
      if (auditor) {
        try {
          const p = pairAt.get(i);
          let o, err;
          for (const kp of auditor.ring) {
            try { o = openInstruction({ chainId: CHAIN, rollupId: id, post: s, member: auditor.member, decapsulationKey: kp.secretKey, txBytes: p?.txBytes }); break; } catch (e) { err = e; }
          }
          if (!o) throw err;
          row.opened = { ...o.body, valid: p ? o.valid : false, checks: o.checks, signed: o.signed };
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
  const alerts = inboxAlerts({ pairs, unbound, bareTxs }, entries);
  return {
    view, head: inbox.headSequence, consumed: inbox.consumedSequence, rows: rows.reverse(),
    coverage: { sealed: pairs.length, bare: bareTxs.length, unbound: unbound.length },
    alerts, alertLevel: alertLevel(alerts),
  };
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
    if (url.pathname === "/api/finality") {
      const id = rollupId();
      const inbox = await rest.getInbox(id);
      const entries = await entriesBetween(id, sinceSeq(), inbox.headSequence);
      const ctx = replayDetailed({ chainId: CHAIN, rollupId: id }, new QledgerLedger(), entries);
      const pairing = pairInstructions(entries, { executed: ctx.executed, links: ctx.links });
      const batches = await rest.listBatches(id);
      const tip = await replayer(id).sync().catch(() => ({ verdicts: new Map() }));
      return json(res, 200, paymentFinality(pairing, entries, batches, tip.verdicts));
    }
    if (url.pathname === "/api/verify-receipt" && req.method === "POST") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      let receipt;
      try { receipt = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
      catch { return json(res, 400, { error: "body must be JSON settlement receipt" }); }
      if (receipt?.receipt) receipt = receipt.receipt;
      const forged = {
        ...receipt,
        stateRoot: typeof receipt.stateRoot === "string" && receipt.stateRoot.length
          ? receipt.stateRoot.slice(0, -1) + (receipt.stateRoot.endsWith("0") ? "1" : "0")
          : receipt.stateRoot,
      };
      const [v, vf] = await Promise.all([
        verifyReceiptDurable(receipt, { client: rdk }),
        verifyReceiptDurable(forged, { client: rdk }),
      ]);
      const matrix = runForgeMatrix(receipt).map(({ id, label, expectFail, changed }) => ({ id, label, expectFail, changed }));
      return json(res, 200, {
        valid: v.valid, pruned: Boolean(v.pruned), prunedReason: v.prunedReason ?? null, reason: v.reason ?? null,
        forgeRejected: !vf.valid,
        forgedValid: vf.valid,
        forgeMatrix: matrix,
        batchIndex: receipt.batchIndex ?? null,
        stateRoot: receipt.stateRoot ?? null,
        axis: withValidityAxis({ settlement: "final", validity: v.valid ? "reexec_ok" : "mismatch", receipt }),
      });
    }
    if (url.pathname === "/" || url.pathname === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(readFileSync(path.join(ROOT, "web", "index.html")));
    }
    res.writeHead(404).end("not found");
  } catch (e) {
    json(res, 500, { error: e.message });
  }
}).listen(PORT, "127.0.0.1", () => console.log(`Bergwacht dashboard: http://127.0.0.1:${PORT}`));
