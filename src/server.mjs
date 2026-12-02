// Bergwacht dashboard: a local, read-only view of the rollup for operators and auditors.
// Binds to 127.0.0.1 only: in auditor view it decrypts with the auditor's key from ~/.config/bergwacht.
//
//   node src/server.mjs            → http://127.0.0.1:8787
//
// Public mode (BERGWACHT_PUBLIC=1, behind a reverse proxy, deploy/vps/): refuses to start next to
// any key, refuses the auditor view, serves web/ by an allowlist, and adds a same-origin read-only
// proxy /rpc/<rest|tm|evm>/… to the public QoreChain endpoints for the browser verifier.

import http from "node:http";
import { readFileSync, existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decodeQledgerTx, kemKeyFingerprint, qledgerAccountId } from "@qorechain/rdk";
import {
  CHAIN, DIR, EXPLORER, EXPLORER_SUFFIX, rdk, rest, ROLES, USERS, hasAccount, loadAccount, kemKeys, kemKeyring, l2Keys, l2Owner, state, rollupId,
  LOG_FILE, bytesToHex,
} from "./lib.mjs";
import { Replayer, isRejected } from "./watchtower.mjs";
import { cachedHistory, historySignature, batchCounts } from "./chain-history.mjs";
import { depositPool } from "./solvency.mjs";
import { ledgerRows } from "./status-view.mjs";
import { replayDetailed, isLinkPost, QledgerLedger } from "./replay.mjs";
import { parseInstructionPost, openInstruction, pairInstructions, l2TxHash } from "./sealed.mjs";
import { entriesBetween } from "./inbox.mjs";
import { publicInbox } from "./public-inbox.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT ?? 8787);
const PUBLIC = process.env.BERGWACHT_PUBLIC === "1";
const addr = (r) => (hasAccount(r) ? loadAccount(r).address : null);

// Inbox bytes are immutable once posted: cache by sequence.
const sinceSeq = () => Number(state.sinceSeq ?? 0);
const replayers = new Map();
// The same replay `bergwacht status` runs (Replayer over allBatches, then preview). In public mode it
// never resumes from a saved snapshot: every ✓ on the site is a re-execution by this process.
const replayer = (id, publicMode = PUBLIC) => {
  const k = `${id}:${publicMode}`;
  if (!replayers.has(k)) replayers.set(k, new Replayer(id, { ours: publicMode ? new Set() : new Set(ROLES.filter(hasAccount).map((r) => loadAccount(r).address)), resume: !publicMode }));
  return replayers.get(k);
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
    return { verdicts: rep.verdicts, final: rep.final, ready: Boolean(rep.tip), batches: rep.batches ?? [], syncError };
  };
}
/**
 * Verified flag for one listed batch. A fresh verdict wins. Otherwise a non-rejected batch at or
 * before the saved snapshot counts as verified "by snapshot": the snapshot only advances past a
 * batch our replay matched (watchtower.mjs, `canAdvance`), so it was checked in an earlier session.
 */
export function batchVerified(b, { verdicts, final }) {
  const v = verdicts.get(`${b.batchIndex}@${b.submittedAt}`);
  // a rejected batch: `verified: false` = our replay reached the chain's verdict (the root is wrong)
  if (v) return v.valid === undefined || (v.rejected && v.valid) ? { verified: null, verifiedBy: null } : { verified: v.valid, verifiedBy: "replay" };
  if (!isRejected(b.status) && b.submittedAt <= final.lastSubmittedAt) return { verified: true, verifiedBy: "snapshot" };
  return { verified: null, verifiedBy: null };
}
const views = new Map();
const viewOf = (id, publicMode = PUBLIC) => { const k = `${id}:${publicMode}`; if (!views.has(k)) views.set(k, verdictView(replayer(id, publicMode))); return views.get(k); };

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
/** The board the server shows: the timer's fresh snapshot ($BERGWACHT_BOARD_FILE) if any, else the committed one. */
export function boardFile(fresh = process.env.BERGWACHT_BOARD_FILE) {
  return fresh && existsSync(fresh) ? fresh : BOARD_FILE;
}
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

/** Our replay's verdict on a rejected root the chain no longer serves (its index was reused). */
const rejectedVerdicts = new Map();
async function verdictOnRejected(id, r) {
  const key = `${r.index}@${r.submittedAt}`;
  if (r.stateRoot === null || r.inboxEnd === null) return null;
  if (!rejectedVerdicts.has(key)) {
    const p = (async () => {
      // Every post up to the rejected batch's end, re-executed from genesis: the root an honest batch
      // over that range has. Same replay as the watchtower's (replayDetailed), so the same verdict.
      const entries = await entriesBetween(id, 0, r.inboxEnd); // 0, not sinceSeq(): the ledger starts empty
      const honest = bytesToHex(replayDetailed({ chainId: CHAIN, rollupId: id }, new QledgerLedger(), entries).stateRoot);
      return { honest, verdict: honest !== r.stateRoot.toLowerCase() ? "agree" : null }; // equal roots: we make no claim
    })();
    p.catch(() => rejectedVerdicts.delete(key));
    rejectedVerdicts.set(key, p);
  }
  return rejectedVerdicts.get(key).catch(() => null);
}

const histories = new Map();
const historyOf = (id) => { if (!histories.has(id)) histories.set(id, cachedHistory(rest, id)); return histories.get(id); };

const keyOf = (b) => `${b.index}@${b.submittedAt}`;

async function overview({ publicMode = PUBLIC } = {}) {
  const id = rollupId();
  const [r, params, inbox, escrow] = await Promise.all([rest.getRollup(id), rest.getParams(), rest.getInbox(id), depositPool(rest, id)]);
  const bond = await rest.getSubmitterBond(id, r.creator).catch(() => ({ amount: "0", pending: 0 }));
  const view = await viewOf(id, publicMode)();
  const { syncError } = view;
  // No state to build on and the sync failed or timed out: preview() would queue behind it. Answer now.
  if (!view.ready) throw Object.assign(new Error(`replay not ready: ${syncError ?? "no state yet"}`), { status: 503, syncError });
  // The history is refetched only when a batch appears or changes status, or the inbox moves.
  const history = await historyOf(id)(historySignature(inbox.consumedSequence, view.batches));
  const rp = replayer(id, publicMode);
  const pv = await rp.preview();
  const keys = !publicMode;
  const locals = keys ? USERS.filter(hasAccount).map((u) => ({ role: u, accountId: bytesToHex(l2Keys(u).accountId), address: loadAccount(u).address })) : [];
  const accounts = ledgerRows({ accounts: pv.ledger.accounts(), links: pv.links, locals })
    .map((a) => ({ owner: a.owner, id: a.id, balance: String(a.balance), nonce: String(a.nonce), wallet: a.wallet, linked: a.linked }));

  // The batch table: every batch the chain still serves (allBatches, the watchtower's listing, which
  // includes a rejected one while it is the newest), plus every rejected root from the fraud events.
  const sub = new Map(history.submissions.map((s) => [keyOf(s), s]));
  const rows = new Map();
  for (const b of view.batches) {
    const row = { index: b.batchIndex, status: b.status, root: b.stateRoot, posts: b.txCount, submittedAt: b.submittedAt, finalizedAt: b.finalizedAt, inboxStart: b.inboxStart, inboxEnd: b.inboxEnd, ...batchVerified(b, view) };
    const s = sub.get(keyOf(row));
    rows.set(keyOf(row), { ...row, submitter: s?.sequencer ?? null, anchored: s ? s.anchored : null });
  }
  for (const rj of history.rejections) {
    if (rj.submittedAt === null) continue;
    const k = keyOf(rj);
    const seen = rows.get(k);
    if (seen) { rows.set(k, { ...seen, status: "rejected" }); continue; }
    const res = await verdictOnRejected(id, rj);
    const ours = res?.verdict ?? null;
    rows.set(k, { index: rj.index, status: "rejected", root: rj.stateRoot, posts: rj.posts, submittedAt: rj.submittedAt, finalizedAt: null, inboxStart: rj.inboxStart, inboxEnd: rj.inboxEnd,
      verified: ours === "agree" ? false : null, verifiedBy: ours === "agree" ? "replay" : null, submitter: rj.submitter, anchored: sub.get(k)?.anchored ?? false, honestRoot: res?.honest ?? null });
  }
  const batches = [...rows.values()].filter((b) => b.inboxEnd === null || b.inboxEnd > sinceSeq()).sort((x, y) => x.submittedAt - y.submittedAt);

  let parties;
  if (keys) {
    parties = [];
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
  } else {
    // No keys here: only what the chain says. The operator is the rollup's creator; any other account
    // that submitted batches is the watcher's escape hatch (THREAT_MODEL T18).
    const others = new Map();
    for (const s of history.submissions) {
      if (!s.sequencer || s.sequencer === r.creator) continue;
      if (!others.has(s.sequencer)) others.set(s.sequencer, new Set());
      others.get(s.sequencer).add(s.index);
    }
    parties = [{ role: "operator", address: r.creator, note: "rollup creator", batches: null },
      ...[...others].map(([address, idx]) => ({ role: "watcher", address, note: "submitted batches without the creator's anchor", batches: [...idx].sort((x, y) => x - y) }))];
    for (const p of parties) p.balance = await rest.getBalance(p.address).catch(() => "0");
  }

  const events = readEvents();
  return {
    chain: CHAIN, explorer: EXPLORER, explorerSuffix: EXPLORER_SUFFIX, rollupId: id, public: publicMode,
    rollup: { status: r.status, settlement: r.settlementMode, creator: r.creator, stake: r.stakeAmount, escrow, stakePool: r.escrowBalance, window: r.challengeWindowSec ?? 3600 },
    params: { minStake: params.minStakeForRollup, minBond: params.minSubmitterBond },
    bond, inbox: { head: inbox.headSequence, consumed: inbox.consumedSequence },
    shared: Boolean(state.shared), sinceSeq: sinceSeq(),
    batches: batches.slice(-30), counts: batchCounts(batches),
    syncError, accounts, parties,
    events: events.length ? events : await fraudEvents(id, history.rejections),
  };
}

/**
 * The log when this host has no events.jsonl (the public site): the chain's own fraud verdicts.
 * Never says our watchtower caused a rejection; `ours` says whether our replay reached the same verdict.
 */
async function fraudEvents(id, rejections) {
  const out = [];
  for (const rj of rejections) {
    out.push({ t: rj.time, kind: "fraud-upheld", rollup: id, index: rj.index, submittedAt: rj.submittedAt, height: rj.height, hash: rj.hash, challenger: rj.challenger, ours: (await verdictOnRejected(id, rj))?.verdict ?? null, source: "chain" });
  }
  return out.reverse();
}

/** Rows for /api/inbox. Only the auditor view may carry an opened body. */
export function inboxRows(view, rows) {
  if (view !== "auditor") return publicInbox(rows);
  return rows;
}

async function inboxView(view, { publicMode = PUBLIC } = {}) {
  const id = rollupId();
  const inbox = await rest.getInbox(id);
  const entries = await entriesBetween(id, sinceSeq(), inbox.headSequence);
  const ctx = replayDetailed({ chainId: CHAIN, rollupId: id }, new QledgerLedger(), entries);
  const { pairs, unbound, bareTxs } = pairInstructions(entries, { executed: ctx.executed, links: ctx.links });
  const pairAt = new Map(pairs.map((p) => [p.i, p]));
  const pairedTx = new Set(pairs.map((p) => p.i + 1));
  const unboundAt = new Map(unbound.map((u) => [u.i, u.reason]));
  const bareAt = new Set(bareTxs.map((b) => b.i));
  const auditor = view === "auditor" && !publicMode && hasAccount("auditor") ? { member: addr("auditor"), ring: kemKeyring("auditor") } : null;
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


// ---------- public site ----------

/** Public mode never runs next to keys: any role file in the key directory stops the server. */
export function assertNoKeys(dir = DIR) {
  const found = ROLES.filter((r) => existsSync(path.join(dir, `${r}.json`)));
  if (found.length) throw new Error(`public mode: ${dir} holds keys (${found.join(", ")}); point BERGWACHT_DIR at an empty directory`);
}

const STATIC_TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".map": "application/json", ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".ico": "image/x-icon", ".wasm": "application/wasm", ".woff2": "font/woff2",
};

/**
 * A file under web/ for a URL path, or null. Allowlist: any non-hidden directory under web/, an
 * extension from STATIC_TYPES, a regular file whose real path stays inside web/ (no `..`, no
 * encoded separators, no dotfiles, no symlink out). `/` is index.html; `/verify` is verify.html.
 */
export function staticFile(webDir, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return null; }
  if (rel === "/") rel = "/index.html";
  if (!rel.startsWith("/") || rel.includes("\0") || rel.includes("\\")) return null;
  const parts = rel.slice(1).split("/");
  if (parts.some((p) => p === "" || p.startsWith("."))) return null;
  if (!path.extname(parts.at(-1))) parts[parts.length - 1] += ".html";
  const type = STATIC_TYPES[path.extname(parts.at(-1)).toLowerCase()];
  if (!type) return null;
  let root, real;
  try { root = realpathSync(webDir); real = realpathSync(path.join(root, ...parts)); } catch { return null; }
  if (!real.startsWith(root + path.sep) || !statSync(real).isFile()) return null;
  return { file: real, type };
}

/**
 * One committed evidence file for the browser verifier (web/verify.html fetches `evidence/<name>`):
 * a flat `<name>.json` in evidence/, real path inside it. Everything in evidence/ is already public
 * in the repo; nothing else from it (no .md, no subdirectories) is served.
 */
export function evidenceFile(evidenceDir, pathname) {
  const m = /^\/evidence\/([\w-][\w.-]*\.json)$/.exec(pathname);
  if (!m) return null;
  let root, real;
  try { root = realpathSync(evidenceDir); real = realpathSync(path.join(root, m[1])); } catch { return null; }
  if (path.dirname(real) !== root || !statSync(real).isFile()) return null;
  return { file: real, type: "application/json" };
}

/** The public QoreChain endpoints this code reads (src/lib.mjs, src/evm.mjs): the only proxy targets. */
export const UPSTREAMS = { rest: rdk.network.endpoints.rest, tm: rdk.network.endpoints.rpc, evm: rdk.network.endpoints.evmRpc };
// CometBFT RPC routes that only read. broadcast_*, unsafe_*, dial_* and the rest are refused.
const TM_READ = new Set(["status", "health", "abci_info", "abci_query", "block", "block_by_hash", "block_results", "blockchain",
  "commit", "header", "header_by_hash", "validators", "tx", "tx_search", "block_search", "consensus_params", "num_unconfirmed_txs"]);
// EVM JSON-RPC methods that only read. eth_send*, personal_*, debug_*, admin_* and the rest are refused.
const EVM_READ = new Set(["eth_call", "eth_getCode", "eth_chainId", "eth_blockNumber", "eth_getBalance", "eth_getStorageAt",
  "eth_getTransactionCount", "eth_getTransactionByHash", "eth_getTransactionReceipt", "eth_getBlockByNumber", "eth_getBlockByHash",
  "eth_getLogs", "eth_gasPrice", "eth_estimateGas", "net_version", "web3_clientVersion"]);
const RPC_PATHS = { rest: "/rpc/rest", tm: "/rpc/tm", evm: "/rpc/evm" };

const fail = (status, message) => Object.assign(new Error(message), { status });

/** Fixed one-minute window per client. */
function limiter(perMinute) {
  const hits = new Map();
  return (ip, now = Date.now()) => {
    let h = hits.get(ip);
    if (!h || now - h.start >= 60000) {
      if (hits.size > 10000) for (const [k, v] of hits) if (now - v.start >= 60000) hits.delete(k);
      h = { start: now, n: 0 };
      hits.set(ip, h);
    }
    return ++h.n <= perMinute;
  };
}

/** The client as the reverse proxy saw it: Caddy sets X-Forwarded-For; we bind 127.0.0.1, so only it reaches us. */
const clientIp = (req) => String(req.headers["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean).at(-1) ?? req.socket.remoteAddress;

function readBody(req, max) {
  if (Number(req.headers["content-length"] ?? 0) > max) return Promise.reject(fail(413, `request body over ${max} bytes`));
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on("data", (c) => { n += c.length; if (n > max) { req.pause(); reject(fail(413, `request body over ${max} bytes`)); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const RPC_FIELDS = ["jsonrpc", "id", "method", "params"];
/**
 * The EVM request the upstream gets: rebuilt from the checked fields only, never the client's bytes.
 * geth matches JSON keys case-insensitively, last one wins, so `{"method":"eth_chainId","Method":"eth_sendRawTransaction"}`
 * would run the second method if forwarded raw. A key that case-folds onto a field but is not spelled
 * exactly is refused outright; other keys are dropped.
 */
export function evmReadOnly(body) {
  let msg;
  try { msg = JSON.parse(body.toString("utf8")); } catch { throw fail(400, "EVM proxy: body is not JSON"); }
  const batch = Array.isArray(msg);
  const calls = batch ? msg : [msg];
  if (calls.length === 0 || calls.length > 20) throw fail(400, "EVM proxy: 1 to 20 calls per request");
  const clean = calls.map((c) => {
    if (!c || typeof c !== "object" || Array.isArray(c) || typeof c.method !== "string") throw fail(400, "EVM proxy: a call without a method");
    const odd = Object.keys(c).find((k) => RPC_FIELDS.includes(k.toLowerCase()) && !RPC_FIELDS.includes(k));
    if (odd) throw fail(400, `EVM proxy: ambiguous key "${odd}"`);
    if (!EVM_READ.has(c.method)) throw fail(403, `EVM proxy: ${c.method} is not a read method`);
    if (c.params !== undefined && (typeof c.params !== "object" || c.params === null)) throw fail(400, "EVM proxy: params must be an array or object");
    return { jsonrpc: "2.0", id: c.id ?? null, method: c.method, params: c.params ?? [] };
  });
  return JSON.stringify(batch ? clean : clean[0]);
}

/** Same-origin read-only proxy: GET to REST / CometBFT read routes, POST of EVM read calls; fixed upstreams. */
async function proxy(req, res, url, { upstreams, limits, allow, inflight }) {
  const m = /^\/rpc\/(rest|tm|evm)(\/.*)?$/.exec(url.pathname);
  if (!m) throw fail(404, "unknown proxy: use /rpc/rest, /rpc/tm or /rpc/evm");
  const [, kind, rest = ""] = m;
  const init = { method: "GET", headers: { accept: "application/json" }, redirect: "error" };
  if (kind === "evm") {
    if (rest !== "" && rest !== "/") throw fail(404, "EVM proxy: POST to /rpc/evm");
    if (req.method !== "POST") throw fail(405, "EVM proxy: POST a JSON-RPC read call");
  } else {
    if (req.method !== "GET" && req.method !== "HEAD") throw fail(405, `${kind} proxy is read-only: GET only`);
    // CometBFT routes are one plain segment (/status, /block?height=…): no sub-paths, no encoded slashes.
    if (kind === "tm" && !(/^\/[a-z_]+$/.test(rest) && TM_READ.has(rest.slice(1)))) throw fail(403, `CometBFT proxy: ${rest || "/"} is not a read route`);
  }
  if (!allow(clientIp(req))) throw fail(429, `over ${limits.perMinute} proxy requests a minute`);
  if (kind === "evm") {
    const body = evmReadOnly(await readBody(req, limits.bodyBytes));
    Object.assign(init, { method: "POST", body, headers: { ...init.headers, "content-type": "application/json" } });
  }
  const base = new URL(upstreams[kind]);
  const target = new URL(upstreams[kind].replace(/\/$/, "") + rest + url.search);
  if (target.origin !== base.origin) throw fail(400, "proxy target left the upstream");
  if (inflight.n >= limits.concurrent) throw fail(503, "proxy busy, retry in a moment");
  inflight.n++;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), limits.timeoutMs);
  try {
    let r;
    try { r = await fetch(target, { ...init, signal: ctrl.signal }); } catch (e) { throw fail(502, `upstream unreachable: ${e.cause?.code ?? e.name}`); }
    const chunks = [];
    let n = 0;
    if (r.body) for await (const c of r.body) {
      n += c.length;
      if (n > limits.responseBytes) { ctrl.abort(); throw fail(502, `upstream answer over ${limits.responseBytes} bytes`); }
      chunks.push(c);
    }
    // Whatever the upstream (or a CDN in front of it) sends, it is data on our origin, never a page.
    res.writeHead(r.status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox" });
    return res.end(Buffer.concat(chunks));
  } finally {
    clearTimeout(timer);
    inflight.n--;
  }
}

/** One shared answer per `ms`: a crowd of viewers costs the chain one set of reads. */
function memo(fn, ms) {
  let at = 0, p = null;
  return () => {
    if (!p || Date.now() - at > ms) { at = Date.now(); p = fn(); p.catch(() => { p = null; }); }
    return p;
  };
}

const AUDITOR_OFF = "auditor view is off on the public site: it decrypts with the auditor's ML-KEM key, which never leaves the auditor's machine. Run `npm run dashboard` locally with the auditor account to see it.";

/** The dashboard's request handler. Public mode: no auditor view, cached API answers. */
export function createApp({ publicMode = PUBLIC, webDir = path.join(ROOT, "web"), evidenceDir = path.join(ROOT, "evidence"), upstreams = UPSTREAMS, rpcLimits = {}, board = () => boardFile() } = {}) {
  const limits = { bodyBytes: 64 * 1024, responseBytes: 8 * 1024 * 1024, perMinute: 600, concurrent: 32, timeoutMs: 20000, ...rpcLimits };
  const ctx = { upstreams, limits, allow: limiter(limits.perMinute), inflight: { n: 0 } };
  const cache = (fn, ms) => (publicMode ? memo(fn, ms) : fn);
  const getOverview = cache(() => overview({ publicMode }), 5000);
  const getInbox = cache(() => inboxView("public", { publicMode }), 10000);
  return async (req, res) => {
    const url = new URL(String(req.url).startsWith("/") ? `http://localhost${req.url}` : "http://localhost/");
    try {
      if (url.pathname.startsWith("/rpc/")) return await proxy(req, res, url, ctx);
      if (req.method !== "GET" && req.method !== "HEAD") throw fail(405, "read-only: GET only");
      if (url.pathname === "/api/config") return json(res, 200, { public: publicMode, rpc: RPC_PATHS });
      if (url.pathname === "/api/overview") return json(res, 200, await getOverview());
      if (url.pathname === "/api/board") { const r = boardResponse(board()); return json(res, r.code, r.body); }
      if (url.pathname === "/api/inbox") {
        const auditor = url.searchParams.get("view") === "auditor";
        if (auditor && publicMode) throw fail(403, AUDITOR_OFF);
        return json(res, 200, auditor ? await inboxView("auditor", { publicMode }) : await getInbox());
      }
      const f = url.pathname.startsWith("/evidence/") ? evidenceFile(evidenceDir, url.pathname) : staticFile(webDir, url.pathname);
      if (!f) throw fail(404, "not found");
      res.writeHead(200, { "content-type": f.type, "cache-control": "no-cache", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
      return res.end(readFileSync(f.file));
    } catch (e) {
      if (res.headersSent) return res.destroy();
      if (e.status === 413) res.setHeader("connection", "close"); // the unread rest of the body dies with the socket
      json(res, e.status ?? 500, { error: e.message, syncError: e.syncError });
    }
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (PUBLIC) assertNoKeys();
  http.createServer(createApp()).listen(PORT, "127.0.0.1", () => console.log(`Bergwacht dashboard${PUBLIC ? " (public mode)" : ""}: http://127.0.0.1:${PORT}`));
}
