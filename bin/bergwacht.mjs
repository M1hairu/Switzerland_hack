#!/usr/bin/env node
// Bergwacht: a post-quantum payment rollup on QoreChain.
// Public settlement, sealed payment instructions (ML-KEM-1024), a watchtower that re-executes every batch.
//
//   bergwacht help
//
// Testnet only. Built on @qorechain/rdk; the rollup lifecycle follows QoreChain's Workshop 4
// example (github.com/qorechain/build-before-qday, Apache-2.0).

import { balanceLines, statusBatches } from "../src/status-view.mjs";
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  signQledgerTx, encodeQledgerTx, decodeQledgerTx, planQledgerBatch, postRollupDataMsg, signerFromEnv, createRdkRegistry,
  verifyQledgerTx, qledgerKeypairFromSeed,
  qledgerWithdrawalProof, buildSettlementReceipt, verifySettlementReceipt, decodeRdkTxError,
  kemKeyFingerprint, QledgerLedger,
} from "@qorechain/rdk";
import {
  DIR, CHAIN, explorerTx, rdk, rest, c, short, qor, sleep, ROLES, USERS, createAccount, loadAccount, hasAccount,
  kemKeys, kemKeyring, rotateKemSeed, l2Keys, connect, check, waitBlocks, state, save, rollupId, log, bytesToHex, stripAnsi,
} from "../src/lib.mjs";
import { sealInstruction, parseInstructionPost, openInstruction, pairInstructions, recipientsFromChain, l2TxHash, sha256 } from "../src/sealed.mjs";
import { batchEntries, entriesBetween } from "../src/inbox.mjs";
import { wallet } from "../src/wallet.mjs";
import { Replayer, isFinal, isRejected, batchKey, allBatches, watchAlerts } from "../src/watchtower.mjs";
import { encodeLink, replayDetailed, isLinkPost } from "../src/replay.mjs";
import { makeTicket, checkTicket } from "../src/disclose.mjs";
import { classifyCheck, statusExit, statusWord, trackTransport } from "../src/check-status.mjs";
const NODE_INFO = `${rdk.network.endpoints.rest}/cosmos/base/tendermint/v1beta1/node_info`;
const statusColor = (st) => (st === "valid" ? c.g : st === "invalid" ? c.r : c.y);
import { paymentStage, withdrawnIndices } from "../src/lifecycle.mjs";
import { checkRef, checkMemo, rfMake, rfFormat, rfValid, rfCompact, matchesInvoice, travelRule, partyName, camt054, camtEntry, checkTravelRule, printable, auditArgs } from "../src/compliance.mjs";
import { subscribeBatches } from "../src/subscribe.mjs";
import { createStreamObserver, pickCheckpoint } from "../src/stream-observer.mjs";
import { postsFromTx, depositsFromTx } from "../src/inbox-read.mjs";
import { anonymizeBoardRows } from "../src/peer-anon.mjs";
import { compareBoard, formatCompare, boardRoot, boardStatus, scanBoardRows } from "../src/board-compare.mjs";
import { coverRollup, skipRollup, tallyCoverage, mergeCoverage } from "../src/net-coverage.mjs";
import { prefillInbox } from "../src/post-fetch.mjs";
const BOARD_IDS_NOTE = "other teams' rollup ids withheld (net-NN); reproduce the full table with: bergwacht board (read-only). idHash = sha256(rollup id), hex: it can be reversed against the public rollup list on purpose, so board --compare works for anyone. stateRoot = the chain's own state_root of batch rootBatch";
import { takeOverPlanMatches } from "../src/escape.mjs";
import { makeChallenger } from "../src/challenge.mjs";
import { batchHistory, historyLines } from "../src/chain-history.mjs";
import { assertFinal, attestArgs, contractFromOnchain, checkSettlement } from "../src/settle.mjs";
import { rollupSolvency, solvencyLine } from "../src/solvency.mjs";
import { parseQor } from "../src/amount.mjs";
import { SigningStargateClient, GasPrice } from "@cosmjs/stargate";
import { qorToEvm, pqcSign, pqcVerify } from "@qorechain/sdk";
import { pqcKeypairFromEnv, isRestNotFound } from "@qorechain/rdk";
import { settler, saveSettler, registerPqc, openWindow, windowStatus, walletFor, publicClient, ARTIFACT } from "../src/evm.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EVIDENCE = path.join(ROOT, "evidence");
const addr = (role) => loadAccount(role).address;
const toUqor = (q) => parseQor(q);

/**
 * Travel Rule profiles per role (fictional): $BERGWACHT_DIR/profiles.json if present, else the
 * repo's config/travel-rule-profiles.json. A role without a profile pays without Travel Rule data.
 */
function profiles() {
  const own = path.join(DIR, "profiles.json");
  const file = existsSync(own) ? own : path.join(ROOT, "config", "travel-rule-profiles.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
}

/** The sealed Travel Rule record for a payment between two roles, or undefined without profiles. */
function travelRuleFor(from, to) {
  const p = profiles();
  if (!p[from] || !p[to]) return undefined;
  return travelRule({ originator: { ...p[from], account: addr(from) }, beneficiary: { ...p[to], account: addr(to) } });
}

function flags(args) {
  const out = { _: [] };
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) {
      const k = args[i].slice(2);
      const v = args[i + 1] && !args[i + 1].startsWith("--") ? args[++i] : true;
      out[k] = v;
    } else out._.push(args[i]);
  }
  return out;
}

const replayers = new Map();
function replayer(id = rollupId()) {
  if (!replayers.has(id)) replayers.set(id, new Replayer(id, { ours: new Set(ROLES.filter(hasAccount).map((r) => loadAccount(r).address)) }));
  return replayers.get(id);
}

/** A user's next L2 nonce, from an independent replay of the inbox (batched and pending posts). */
async function nonceOf(user) {
  const pv = await replayer().preview();
  return pv.ledger.get(l2Keys(user).accountId).nonce;
}

/**
 * Executed flags and links for an inbox range, replayed from an empty state. Exact for our own
 * accounts when the range starts before they first appear (as with `bw use`).
 */
function rangeContext(id, entries) {
  const r = replayDetailed({ chainId: CHAIN, rollupId: id }, new QledgerLedger(), entries);
  return { executed: r.executed, links: r.links, withdrawalOf: r.withdrawalOf };
}
const sinceSeq = () => Number(state.sinceSeq ?? 0);

/** The last final batch that carried one of our posts. */
async function ourLastFinalBatch(id) {
  const tip = await replayer(id).sync();
  const fin = tip.ourBatches.filter((o) => o.final).sort((x, y) => y.submittedAt - x.submittedAt);
  if (!fin.length) throw new Error("none of our posts is in a final batch yet");
  return fin[0].index;
}
const shared = () => Boolean(state.shared);

/** Send [sealed instruction, L2 tx] as ONE hybrid-signed QoreChain transaction from `from`'s wallet. */
async function postPair(from, id, post, txBytes, what) {
  const w = await wallet(from);
  const poster = addr(from);
  const msgs = [postRollupDataMsg({ poster, rollupId: id, data: post }), postRollupDataMsg({ poster, rollupId: id, data: txBytes })];
  let res;
  try {
    res = await w.signAndBroadcast(msgs, "auto");
  } catch (e) {
    throw new Error(`${what} refused: ${e.message}`);
  }
  console.log(`  ${c.g("ok")}  ${what}  ${c.d(`block ${res.height}  ${explorerTx(res.transactionHash)}`)}`);
  console.log(c.d(`      one tx, two posts: sealed instruction (${post.length} B, ML-KEM-1024) + L2 tx ${short(bytesToHex(l2TxHash(txBytes)))} (ML-DSA-44)`));
  log({ kind: "tx", what: stripAnsi(what), height: res.height, hash: res.transactionHash });
  return res;
}

/** Open audited payments for an inbox range and print the selected report. */
async function auditRows(fromArg, toArg, xmlOut, invoice) {
  const id = rollupId();
  const inbox = await rest.getInbox(id);
  const from = Number(fromArg ?? sinceSeq());
  const to = Number(toArg ?? inbox.headSequence);
  // execution context always from where our accounts start; only the requested range is shown
  const all = await entriesBetween(id, Math.min(from, sinceSeq()), to);
  const shown = (x) => all[x.i].seq > from;
  const ctx = rangeContext(id, all);
  const ctxAll = pairInstructions(all, ctx);
  // lifecycle: posted → in batch → final → withdrawn. Withdrawal indices from our own replay are
  // exact only when it starts at the rollup's first post (our own rollup).
  const batches = await allBatches(id);
  const paidOut = invoice ? new Set() : await withdrawnIndices(rest, id).catch((e) => {
    console.log(c.d(`  (withdrawals query failed, paid-out exits show as final: ${e.message.slice(0, 80)})`));
    return new Set();
  });
  const fromStart = Math.min(from, sinceSeq()) === 0;
  const stage = (i) => paymentStage({ seq: all[i].seq, batches, withdrawal: fromStart ? ctx.withdrawalOf[i] : undefined, withdrawn: paidOut });
  const stageOf = (s) => {
    const label = s.stage === "in batch" ? `in batch ${s.batch}` : s.stage === "posted" ? "posted" : `${s.stage} (batch ${s.batch})`;
    const col = s.stage === "posted" ? c.d : s.stage === "in batch" ? c.y : c.g;
    return col(label.padEnd(20)) + (s.rejected.length ? c.d(` survived rejected batch ${s.rejected.join(", ")}`) : "");
  };
  const entries = all;
  const pairs = ctxAll.pairs.filter(shown), unbound = ctxAll.unbound.filter(shown), bareTxs = ctxAll.bareTxs.filter(shown);
  const me = addr("auditor");
  const ring = kemKeyring("auditor");
  if (!invoice) console.log(c.b(`auditor ${me}: inbox posts ${from + 1}..${to} of ${id}`));
  const rows = [];
  let unreadable = 0;
  for (const p of pairs) {
    let line;
    try {
      let r, lastErr, keyNo = 0;
      for (const [k, kp] of ring.entries()) {
        try { r = openInstruction({ chainId: CHAIN, rollupId: id, post: p.post, member: me, decapsulationKey: kp.secretKey, txBytes: p.txBytes }); keyNo = k; break; } catch (e) { lastErr = e; }
      }
      if (!r) throw lastErr;
      if (keyNo > 0) r.body.memo = `${r.body.memo ?? ""} [opened with rotated-out key #${keyNo}]`.trim();
      const l2Seq = entries[p.i + 1].seq;
      const l2Stage = stage(p.i + 1);
      const row = { seq: entries[p.i].seq, ...r.body, valid: r.valid, stage: l2Stage.stage, l2Seq, batch: l2Stage.batch };
      if (invoice) {
        if (matchesInvoice(row, invoice, p.txBytes)) rows.push(row);
        continue;
      }
      const ok = r.valid ? c.g("reconciled") : c.r(`MISMATCH ${JSON.stringify(r.checks)}`);
      const payee = USERS.includes(r.body.payee) ? r.body.payee : short(r.body.payee);
      // Travel Rule: re-validated here (the payer's client may not be ours), and the sealed
      // originator wallet must be the wallet that signed the post. Sealed text is printed with
      // control characters replaced, so a memo cannot drive the terminal.
      const tr = r.body.tr;
      let trNote = "";
      if (tr !== undefined) {
        const errs = checkTravelRule(tr);
        trNote = errs.length
          ? `  ${c.r(`TR INVALID: ${printable(errs.join("; ")).slice(0, 120)}`)}`
          : `  ${c.d(`TR ${printable(partyName(tr.o))} → ${printable(partyName(tr.b))}`)}${tr.o.a === p.poster ? "" : c.r(" (TR originator wallet ≠ poster)")}`;
      }
      const rf = rfValid(r.body.ref) ? c.d(" RF✓") : "";
      line = `  #${String(entries[p.i].seq).padStart(3)}  ${printable(r.body.payer).padEnd(4)} → ${printable(payee).padEnd(18)} ${qor(r.body.amount).padStart(12)}  ${c.cy(printable(r.body.ref).padEnd(14))}${rf} ${r.body.memo ? `"${printable(r.body.memo)}"` : ""}${trNote}  ${ok}  ${stageOf(l2Stage)}`;
      rows.push(row);
    } catch (e) {
      unreadable++;
      line = `  #${String(entries[p.i].seq).padStart(3)}  ${c.r("cannot open")}: ${e.message.slice(0, 80)}`;
    }
    if (!invoice) console.log(line);
  }
  if (invoice) {
    printInvoice(id, invoice, rows, entries, ctx.executed);
    if (unreadable) console.log(`  ${unreadable} bound instructions could not be opened by this auditor`);
    return;
  }
  for (const u of unbound) console.log(`  #${String(entries[u.i].seq).padStart(3)}  ${c.y("sealed post not bound")}: ${u.reason}`);
  for (const b of bareTxs) console.log(`  #${String(entries[b.i].seq).padStart(3)}  ${c.y("L2 tx with no sealed instruction")} from ${short(b.poster)}`);
  console.log(c.d(`  ${pairs.length} sealed payments, ${unbound.length} unbound posts, ${bareTxs.length} bare L2 txs`));
  log({ kind: "audit", pairs: pairs.length, unbound: unbound.length, bare: bareTxs.length, reconciled: rows.filter((r) => r.valid).length });
  if (xmlOut) writeCamt054(id, rows, xmlOut);
  return rows;
}

/** Report final and pending transfers for one RF invoice, in exact uQOR. */
function printInvoice(id, { ref, payee, amount }, rows, entries, executed) {
  console.log(`Invoice ${ref} for L2 account ${payee} on ${id}`);
  const payments = new Map();
  let final = 0n, pending = 0n;
  for (const row of rows) {
    const value = BigInt(row.amount);
    payments.set(row.l2Tx, row.l2Seq);
    if (row.stage === "final") final += value;
    else pending += value;
    const stage = row.stage === "in batch" ? `in batch ${row.batch} (pending)`
      : row.stage === "final" ? `final (batch ${row.batch})` : "posted (pending)";
    console.log(`  #${row.l2Seq} ${value} uQOR ${stage}`);
  }
  for (const [i, { seq, payload }] of entries.entries()) {
    if (executed[i]) continue;
    const original = payments.get(bytesToHex(l2TxHash(payload)));
    if (original !== undefined && original < seq) console.log(`  #${seq} duplicate of #${original}`);
  }
  const status = final >= amount ? "closed" : final > 0n ? "partial" : "open";
  const due = final < amount ? amount - final : 0n;
  const overpaid = final > amount ? `, ${final - amount} uQOR overpaid` : "";
  console.log(`  ${status}: ${final} of ${amount} uQOR final, ${pending} uQOR pending, ${due} uQOR due${overpaid}`);
}

/** camt.054 for the reconciled rows: one notification per user account, written to evidence/ or stdout. */
function writeCamt054(id, rows, out) {
  const createdAt = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  // payer is a user role; payee is a user role (transfer) or a qor1 address (exit, fast exit).
  // Names come only from the sealed Travel Rule record (camtEntry); accounts are wallet addresses.
  const accountOf = (who) => (USERS.includes(who) ? addr(who) : who);
  const ok = rows.filter((r) => r.valid);
  const notifications = USERS.filter(hasAccount).map((u) => ({
    id: `${id}-${u}`.slice(0, 35), account: addr(u),
    entries: ok.filter((r) => r.payer === u || r.payee === u).map((r) => camtEntry(r, accountOf)),
  }));
  const xml = camt054({ msgId: `BW-${id}-${Date.now().toString(36)}`.slice(0, 35), createdAt, notifications });
  if (out === "-") { process.stdout.write(xml); return; }
  const file = typeof out === "string" ? path.resolve(out) : path.join(EVIDENCE, `camt054-${id}.xml`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, xml);
  console.log(c.d(`  ISO 20022 camt.054: ${ok.length} reconciled payments, ${notifications.length} account notifications → ${file.startsWith(ROOT) ? path.relative(ROOT, file) : file}`));
}

// Solvency invariant (#21). The watch loop reports one alert per confirmed deficit.
let lastSolvency = "";
async function solvency(rp, id, alerts) {
  try {
    const s = await rollupSolvency(rest, rp, id, withdrawnIndices);
    const line = solvencyLine(s, qor);
    const reportBreach = alerts?.reserve(s);
    if (alerts && (s.ok ? line === lastSolvency : !reportBreach)) return;
    lastSolvency = line;
    console.log(`  ${s.unknown ? c.d(line) : s.ok ? c.g(line) : c.r(line)}`);
    if (!alerts && !s.ok) log({ kind: "solvency-breach", rollup: id, escrow: String(s.escrow), liabilities: String(s.liabilities) });
  } catch (e) { console.log(c.d(`  (solvency check failed: ${e.message.slice(0, 100)})`)); }
}

/**
 * `board --coverage`: replay every active rollup with no post cap and count each batch as reproduced
 * (committed inbox range hash AND state root match), divergent or unchecked (with a reason).
 * `board --only <rollup id | sha256(id)> [--batch N]`: the same for one rollup, printing batch N's evidence.
 * Read-only: no key, no transaction.
 */
async function boardCoverage({ f, all, tip, jobs, idHash }) {
  const rp = new Map();
  const budgetAt = f.minutes ? Date.now() + Number(f.minutes) * 60_000 : undefined;
  const conc = f.concurrency && f.concurrency !== true ? Number(f.concurrency) : 8; // batches whose RPC reads are in flight at once
  // --cache <dir> also keeps a validated checkpoint per rollup (#291): an interrupted run resumes where it stopped
  const newReplayer = (id) => {
    const cp = f.cache && f.cache !== true ? { file: path.join(f.cache, `${Buffer.from(sha256(new TextEncoder().encode(id))).toString("hex")}.checkpoint.json`), every: 100 } : undefined;
    if (cp) mkdirSync(f.cache, { recursive: true });
    const r = new Replayer(id, { resume: false, commitCheck: true, prepareProofs: false, checkpoint: cp, concurrency: conc, deadline: budgetAt });
    rp.set(id, r); return r;
  };
  const only = f.only === true ? (() => { throw new Error("usage: board --only <rollup id | sha256(rollup id)> [--batch N]"); })() : f.only;
  const list = only ? all.filter((r) => r.rollupId === only || idHash(r.rollupId) === String(only).toLowerCase()) : all;
  if (!list.length) throw new Error(`no active rollup matches ${only}`);
  const deadline = f.minutes ? Date.now() + Number(f.minutes) * 60_000 : Infinity;
  console.log(c.b(`Bergwacht network coverage at height ${tip}: ${list.length} active rollups, every batch replayed, no post cap`));
  const rows = await scanBoardRows(list, jobs, async (r) => {
    // --cache <dir>: each finished rollup is kept (with the height it was replayed at), so a crash loses one rollup, not the run
    const cacheFile = f.cache && f.cache !== true ? path.join(f.cache, `${idHash(r.rollupId)}.json`) : undefined;
    let skipped = false;
    let out = cacheFile && existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, "utf8")) : undefined;
    if (!out) {
      skipped = Date.now() > deadline;
      // --parallel-posts N: download this rollup's posts in N parallel pages first (coverage path only; the index file is the one `watch` uses).
      // With --cache, each page is checkpointed so a budget stop resumes the history scan without re-reading finished pages (#291).
      const pp = Number(f["parallel-posts"]);
      if (!skipped && f["parallel-posts"] && r.executionVm === "qledger-v1") {
        const t0 = Date.now();
        try {
          const res = await prefillInbox({
            rest, rollupId: r.rollupId, dir: DIR, concurrency: pp, deadline,
            pageCacheDir: f.cache && f.cache !== true ? path.join(f.cache, "pages") : undefined,
            log: (m) => console.log(c.d(`    ${idHash(r.rollupId).slice(0, 8)} ${m} (${Math.round((Date.now() - t0) / 1000)}s)`)),
          });
          console.log(c.d(`    posts ready: head ${res.head}${res.reused ? " (index reused)" : ""}, ${Math.round((Date.now() - t0) / 1000)}s`));
        } catch (e) {
          if (!/budget|deadline|unfinished/i.test(String(e?.message || e))) throw e;
          skipped = true;
          out = await skipRollup(r, { rest }, "run budget exhausted: inbox history scan unfinished");
          console.log(c.d(`    posts scan paused under budget (${Math.round((Date.now() - t0) / 1000)}s): ${e.message}`));
        }
      }
      if (!out) out = skipped
        ? await skipRollup(r, { rest }, "run budget exhausted: the replay of this rollup did not complete")
        : await coverRollup(r, { rest, newReplayer });
      out.replayedAtHeight = await rest.getLatestHeight().catch(() => undefined);
      if (cacheFile && !skipped && !rp.get(r.rollupId)?.stopped && !out.batches.some((b) => b.state === "unchecked" && /RPC failure/.test(b.reason))) { mkdirSync(f.cache, { recursive: true }); writeFileSync(cacheFile, JSON.stringify(out)); }
    }
    const n = (st) => out.batches.filter((b) => b.state === st).length;
    console.log(`  ${(only ? r.rollupId : idHash(r.rollupId).slice(0, 12)).padEnd(24)} ${String(out.batches.length).padStart(5)} batches  ${n("reproduced")} reproduced, ${n("divergent")} divergent, ${n("unchecked")} unchecked${out.reason ? `  (${out.reason})` : ""}`);
    return { ...out, idHash: idHash(r.rollupId), rollupId: r.rollupId };
  });
  if (only && f["merge-prev"] && f.batch === undefined) {
    // --merge-prev <evidence json>: keep the other rollups' rows (each with its own replayedAtHeight), replace this one's
    if (f["merge-prev"] === true) throw new Error("usage: --merge-prev <evidence/net-coverage.json>");
    const prev = JSON.parse(readFileSync(f["merge-prev"], "utf8"));
    const fresh = tallyCoverage({ at: "", height: tip, rollups: anonymizeBoardRows(rows.map(({ rollupId, ...x }) => x)) }).rollups;
    const doc = mergeCoverage(prev, fresh, { at: new Date().toISOString(), height: tip });
    doc.command = `node bin/bergwacht.mjs board --coverage --only ${rows[0].idHash} --parallel-posts ${f["parallel-posts"] || 1} --merge-prev evidence/net-coverage.json`;
    writeFileSync(f["merge-prev"], JSON.stringify(doc, null, 2) + "\n");
    console.log(c.b(`  total ${doc.total}: ${doc.reproduced} reproduced, ${doc.divergent} divergent, ${doc.unchecked} unchecked; ${doc.rollupsCovered}/${doc.rollupsListed} rollups with a reproduced batch; updated ${f["merge-prev"]}`));
    if (!doc.reconciled) throw new Error("totals do not reconcile");
    return;
  }
  if (only) {
    const row = rows[0], batchArg = f.batch;
    if (batchArg !== undefined) {
      if (batchArg === true || !Number.isInteger(Number(batchArg))) throw new Error("usage: --batch <index>");
      const b = row.batches.find((x) => x.index === Number(batchArg));
      const rec = rp.get(row.rollupId)?.batches?.find((x) => x.batchIndex === Number(batchArg));
      if (!b || !rec) throw new Error(`batch ${batchArg} is not an active batch of this rollup`);
      const v = rp.get(row.rollupId).verdicts.get(batchKey(rec));
      console.log(`  batch ${b.index}: ${b.state === "reproduced" ? c.g(b.state) : c.r(b.state)}${b.reason ? ` (${b.reason})` : ""}`);
      console.log(`    committed dataHash   ${rec.dataHash}\n    replayed range hash  ${v?.commit?.replayedDataHash}\n    published stateRoot  ${rec.stateRoot}\n    replayed stateRoot   ${v?.honestRoot}`);
      process.exitCode = b.state === "reproduced" ? 0 : 1;
    }
    return;
  }
  const anon = anonymizeBoardRows(rows.map(({ rollupId, ...x }) => x));
  const t = tallyCoverage({ at: new Date().toISOString(), height: tip, rollups: anon });
  const sample = (() => {
    const ours = rows.find((r) => r.rollupId === "bergwacht-1");
    const b = ours?.batches.filter((x) => x.state === "reproduced").at(-1);
    return b ? { rollup: "bergwacht-1", batch: b.index, command: `node bin/bergwacht.mjs board --only bergwacht-1 --batch ${b.index}` } : undefined;
  })();
  const doc = {
    ...t,
    scope: "active rollups on the testnet; total counts non-rejected batches (rejected ones are listed per rollup); reproduced = inbox range hash and state root both match",
    command: `node bin/bergwacht.mjs board --coverage --jobs ${jobs}`,
    ids: BOARD_IDS_NOTE, ...(sample ? { sample } : {}),
  };
  mkdirSync(EVIDENCE, { recursive: true });
  writeFileSync(path.join(EVIDENCE, "net-coverage.json"), JSON.stringify(doc, null, 2) + "\n");
  console.log(c.b(`  total ${t.total}: ${t.reproduced} reproduced, ${t.divergent} divergent, ${t.unchecked} unchecked; ${t.rollupsCovered}/${t.rollupsListed} rollups with a reproduced batch; saved evidence/net-coverage.json`));
  for (const [why, n] of Object.entries(t.reasons)) console.log(c.d(`    unchecked ${n}: ${why}`));
  if (!t.reconciled) throw new Error("totals do not reconcile");
}

const cmds = {
  // ---------- setup ----------
  async init() {
    for (const role of ROLES) {
      const a = await createAccount(role);
      const l2 = a.l2Seed ? c.d(`  L2 ${short(bytesToHex(l2Keys(role).accountId))}`) : "";
      console.log(`${role.padEnd(9)} ${a.address}${l2}`);
    }
    console.log(c.d(`\nkeys in ${DIR} (mode 0600, never printed)`));
    console.log(c.d("guest on bergwacht-1: send ~60 QOR to operator above, then: bergwacht fund / keys / use bergwacht-1"));
    console.log(c.d("own rollup (optional): fund operator with ~12,100 QOR (stake 10k + bond 1k + fees), then: bergwacht fund && create"));
  },

  async balances() {
    for (const role of ROLES) {
      if (!hasAccount(role)) continue;
      const b = await rest.getBalance(addr(role)).catch(() => "0");
      console.log(`${role.padEnd(9)} ${addr(role)}  ${qor(b)}`);
    }
  },

  // Operator pays a few QOR to every other account for fees.
  async fund(amount = "3") {
    const w = await wallet("operator");
    for (const role of ROLES.filter((r) => r !== "operator")) {
      const have = BigInt(await rest.getBalance(addr(role)).catch(() => "0"));
      if (have >= BigInt(toUqor(amount)) / 2n) { console.log(`  ${role.padEnd(9)} has ${qor(have)}: skip`); continue; }
      const res = await w.bankSend(addr(role), [{ denom: "uqor", amount: String(toUqor(amount)) }], { fee: "auto" });
      console.log(`  ${c.g("ok")}  ${amount} QOR → ${role}  ${c.d(`${explorerTx(res.transactionHash)}`)}`);
      log({ kind: "tx", what: `operator → ${role} ${amount} QOR (fees)`, hash: res.transactionHash });
    }
  },

  // Each party publishes its ML-KEM-1024 key in QoreChain's KEM registry (the public phone book).
  async keys() {
    for (const role of ["auditor", "watcher", ...USERS]) {
      const local = kemKeys(role);
      const on = await rest.getKemKey(addr(role)).catch(() => undefined);
      const fp = bytesToHex(kemKeyFingerprint(local.publicKey)).slice(0, 16);
      if (on && on.publicKey.toLowerCase() === bytesToHex(local.publicKey)) {
        console.log(`  ${role.padEnd(8)} ML-KEM-1024 key on chain since block ${on.registeredHeight}  ${c.d(`fp ${fp}…`)}`);
        continue;
      }
      const tx = await connect(role);
      check(await tx.registerKemKey({ publicKey: local.publicKey }, { fee: "auto" }), `${role}: register ML-KEM-1024 key ${c.d(`fp ${fp}…`)}`);
    }
  },

  // ---------- rollup lifecycle ----------
  async rollups() {
    const all = await rest.listRollups();
    const params = await rest.getParams();
    console.log(c.b(`Rollups on the QoreChain testnet: ${all.length}`) + c.d(`   (stake ${qor(params.minStakeForRollup)}, submitter bond ${qor(params.minSubmitterBond)})`));
    for (const r of all.sort((a, b) => b.createdHeight - a.createdHeight)) {
      const st = r.status.replace("ROLLUP_STATUS_", "").toLowerCase();
      console.log(`  ${r.rollupId.padEnd(26)} ${(st === "active" ? c.g : c.d)(st.padEnd(8))} ${r.settlementMode.replace("SETTLEMENT_MODE_", "").toLowerCase().padEnd(12)} since block ${r.createdHeight}`);
    }
  },

  async create(name) {
    const tx = await connect("operator");
    const params = await rest.getParams();
    const id = state.rollupId ?? name ?? `bergwacht-${Date.now().toString(36).slice(-5)}`;
    console.log(c.b(`operator ${tx.address}, rollup ${id}`));
    if (!state.rollupId) {
      // profile "nft" is the RDK preset name for optimistic + fraud proofs (the other is "custom"); we need the
      // fraud-proof path for the watchtower. Nothing NFT-specific is used. No other reason is recorded.
      check(await tx.createRollup({ rollupId: id, profile: "nft", vmType: "native", stakeAmount: params.minStakeForRollup, executionVm: "qledger-v1", sequencing: "based" }, { fee: "auto" }),
        `createRollup: optimistic, qledger-v1, based sequencing (stake ${qor(params.minStakeForRollup)})`);
      state.rollupId = id;
      state.batches = {};
      save();
    }
    if (!state.bonded) {
      check(await tx.bondRollupSubmitter({ rollupId: id, amount: params.minSubmitterBond }, { fee: "auto" }), `bond the submitter (${qor(params.minSubmitterBond)})`);
      state.bonded = true; save();
    }
  },

  async bond() {
    const id = rollupId();
    const tx = await connect("operator");
    const params = await rest.getParams();
    const have = BigInt((await rest.getSubmitterBond(id, tx.address)).amount);
    const need = BigInt(params.minSubmitterBond) - have;
    if (need <= 0n) { console.log(`bond ${qor(have)}: nothing to add`); return; }
    check(await tx.bondRollupSubmitter({ rollupId: id, amount: need.toString() }, { fee: "auto" }), `bond +${qor(need)}`);
  },

  // Operator credits a user's L2 account from QoreChain (QOR goes into the rollup's escrow).
  async deposit(user, amount) {
    if (!USERS.includes(user) || !amount) throw new Error("usage: bergwacht deposit <ana|ben> <QOR>");
    const id = rollupId();
    const tx = await connect("operator");
    check(await tx.depositToRollup({ rollupId: id, account: l2Keys(user).accountId, amount: toUqor(amount) }, { fee: "auto" }), `deposit ${amount} QOR for ${user}`);
  },

  // Run Bergwacht on an existing based qledger-v1 rollup: anyone may post, deposit, withdraw
  // and challenge there; its operator batches our posts with ML-DSA-87 anchors.
  async use(id) {
    if (!id) throw new Error("usage: bergwacht use <rollup-id>   (or: bergwacht use own)");
    if (id === "own") { delete state.shared; delete state.sinceSeq; delete state.rollupId; save(); console.log("back to our own rollup: bergwacht create"); return; }
    const r = await rest.getRollup(id);
    const inbox = await rest.getInbox(id);
    if (inbox.sequencing !== "based") throw new Error(`${id} is not based-sequenced: we could not post to it`);
    state.rollupId = id; state.shared = true; state.sinceSeq = inbox.headSequence; save();
    console.log(`using ${c.b(id)} (operator ${short(r.creator)}), our posts start after #${inbox.headSequence}`);
    console.log(c.d("replaying its history once so our watchtower has the full state (cached afterwards)…"));
    const tip = await replayer(id).sync();
    console.log(`  ${c.g("ok")}  replayed to inbox #${tip.inboxEnd}; ${tip.pending.length} batches still in their challenge window`);
  },

  // Each user links its QoreChain wallet to its L2 account: an ML-DSA-44 signature by the L2 key
  // over the wallet address, posted from that wallet. Sealed instructions only bind through it.
  async link() {
    const id = rollupId();
    const pv = await replayer(id).preview();
    for (const u of USERS) {
      const k = l2Keys(u);
      if (pv.links.get(bytesToHex(k.accountId)) === addr(u)) { console.log(`  ${u.padEnd(4)} already linked`); continue; }
      const w = await wallet(u);
      const payload = encodeLink({ chainId: CHAIN, rollupId: id, poster: addr(u), publicKey: k.publicKey, secretKey: k.secretKey });
      const res = await w.signAndBroadcast([postRollupDataMsg({ poster: addr(u), rollupId: id, data: payload })], "auto");
      console.log(`  ${c.g("ok")}  ${u}: wallet ${short(addr(u))} ↔ L2 ${short(bytesToHex(k.accountId))} (ML-DSA-44 link, ${payload.length} B)  ${c.d(`${explorerTx(res.transactionHash)}`)}`);
      log({ kind: "tx", what: `${u} links wallet to L2 account`, height: res.height, hash: res.transactionHash });
    }
  },

  // ---------- payments ----------
  async pay(...args) {
    const f = flags(args);
    const [from, to, amount] = f._;
    if (!USERS.includes(from) || !USERS.includes(to) || !amount) throw new Error('usage: bergwacht pay <from> <to> <QOR> --ref RF18539007547034 --memo "…"');
    // checked before any key is read or anything is sent
    const ref = checkRef(f.ref === true ? "" : f.ref);
    const memo = checkMemo(f.memo === true ? "" : f.memo);
    const tr = travelRuleFor(from, to);
    const id = rollupId();
    const nonce = await nonceOf(from);
    const l2 = signQledgerTx({ chainId: CHAIN, rollupId: id, ...l2Keys(from), nonce, to: l2Keys(to).accountId, amount: toUqor(amount) });
    const txBytes = encodeQledgerTx(l2);
    const recipients = await recipientsFromChain(rest, [addr(from), addr(to), addr("auditor")]);
    if (f["stale-auditor"]) {
      const old = kemKeyring("auditor")[1];
      if (!old) throw new Error("no rotated-out auditor key: run  bergwacht rotate auditor  first");
      recipients[2] = { member: addr("auditor"), encapsulationKey: old.publicKey };
      console.log(c.y("  (simulating a payer that cached the auditor's OLD key)"));
    }
    const post = sealInstruction({ chainId: CHAIN, rollupId: id, txBytes, recipients, body: { ref, memo, payer: from, payee: to, ...(tr && { tr }) } });
    const trNote = tr ? `, Travel Rule ${partyName(tr.o)} → ${partyName(tr.b)}` : "";
    await postPair(from, id, post, txBytes, `${from} pays ${to} ${amount} QOR  ${c.cy(`[sealed: ${ref || "no ref"}${trNote}]`)}`);
  },

  // ISO 11649 RF creditor reference from an invoice number (offline).
  async rf(invoice) {
    if (!invoice) throw new Error("usage: bergwacht rf <invoice-number>");
    const ref = rfMake(invoice);
    console.log(`${ref}   ${c.d(`print form: ${rfFormat(ref)}`)}`);
  },

  // A user asks to leave the rollup: an L2 withdrawal to its own qor1 address, with a sealed reason.
  async exit(...args) {
    const f = flags(args);
    const [user, amount] = f._;
    if (!USERS.includes(user) || !amount) throw new Error('usage: bergwacht exit <user> <QOR> --ref W-1 --memo "…"');
    const ref = checkRef(f.ref === true ? "" : f.ref);
    const memo = checkMemo(f.memo === true ? "" : f.memo);
    const id = rollupId();
    const nonce = await nonceOf(user);
    const l2 = signQledgerTx({ chainId: CHAIN, rollupId: id, ...l2Keys(user), nonce, recipient: addr(user), amount: toUqor(amount) });
    const txBytes = encodeQledgerTx(l2);
    const recipients = await recipientsFromChain(rest, [addr(user), addr("auditor")]);
    const post = sealInstruction({ chainId: CHAIN, rollupId: id, txBytes, recipients, body: { ref, memo, payer: user, payee: addr(user) } });
    await postPair(user, id, post, txBytes, `${user} withdraws ${amount} QOR to QoreChain  ${c.cy(`[sealed: ${ref || "no ref"}]`)}`);
  },

  // Fast exit: the user withdraws to the liquidity provider (our watcher) and seals "pay me here".
  // The LP pays at once after checking, in its own replay, that the withdrawal executes; it
  // collects the withdrawal itself after the challenge window. No waiting for the user.
  async fastexit(...args) {
    const f = flags(args);
    const [user, amount] = f._;
    if (!USERS.includes(user) || !amount) throw new Error("usage: bergwacht fastexit <user> <QOR> [--fee-bps 50]");
    const id = rollupId();
    const lp = "watcher";
    const nonce = await nonceOf(user);
    const l2 = signQledgerTx({ chainId: CHAIN, rollupId: id, ...l2Keys(user), nonce, recipient: addr(lp), amount: toUqor(amount) });
    const txBytes = encodeQledgerTx(l2);
    const recipients = await recipientsFromChain(rest, [addr(user), addr(lp), addr("auditor")]);
    const feeBps = Number(f["fee-bps"] ?? 50);
    const post = sealInstruction({ chainId: CHAIN, rollupId: id, txBytes, recipients, body: { ref: `FX-${Date.now().toString(36)}`, memo: "fast exit", payer: user, payee: addr(lp), fastExit: { payTo: addr(user), feeBps } } });
    await postPair(user, id, post, txBytes, `${user} fast-exits ${amount} QOR through the LP ${c.cy(`[sealed: pay ${short(addr(user))}, fee ${feeBps / 100}%]`)}`);
    console.log(c.d("  next: bergwacht lp  (the LP pays now, collects after the window)"));
  },

  // The LP side: pay every valid fast exit sealed to us, once; give the user an ML-DSA-87 receipt.
  async lp() {
    const id = rollupId();
    const lp = "watcher";
    const me = addr(lp);
    const pv = await replayer(id).preview();
    const { pairs } = pairInstructions(pv.entries, { executed: pv.executed, links: pv.links });
    state.lpPaid ??= {};
    const ring = kemKeyring(lp);
    let paid = 0;
    for (const p of pairs) {
      if (!p.post.members.includes(me)) continue;
      const key = bytesToHex(p.post.txHash);
      if (state.lpPaid[key]) continue;
      let o;
      for (const kp of ring) { try { o = openInstruction({ chainId: CHAIN, rollupId: id, post: p.post, member: me, decapsulationKey: kp.secretKey, txBytes: p.txBytes }); break; } catch { /* next key */ } }
      if (!o?.valid || !o.body.fastExit) continue;
      const tx = decodeQledgerTx(p.txBytes);
      if (tx.recipient !== me) { console.log(c.y(`  #${pv.entries[p.i].seq}: withdrawal is not to the LP: skip`)); continue; }
      const w = pv.withdrawals.find((x) => x.recipient === me && x.amount === tx.amount && !Object.values(state.lpPaid).some((q) => q.index === String(x.index)));
      if (!w) { console.log(c.y(`  #${pv.entries[p.i].seq}: no matching withdrawal in our replay yet`)); continue; }
      const pay = (tx.amount * BigInt(10_000 - Number(o.body.fastExit.feeBps ?? 50))) / 10_000n;
      const wl = await wallet(lp);
      const res = await wl.bankSend(o.body.fastExit.payTo, [{ denom: "uqor", amount: String(pay) }], { fee: "auto" });
      // ML-DSA-87 receipt from the LP: what was paid against which withdrawal
      const pqc = await pqcKeypairFromEnv(rdk, me, { QORE_MNEMONIC: loadAccount(lp).mnemonic });
      const receipt = { type: "bergwacht-fast-exit", chainId: CHAIN, rollupId: id, inboxSeq: pv.entries[p.i + 1].seq, l2Tx: key, withdrawalIndex: String(w.index), amount: String(tx.amount), paid: String(pay), payTo: o.body.fastExit.payTo, lp: me, payTx: res.transactionHash };
      const msg = new TextEncoder().encode(JSON.stringify(receipt));
      const sig = pqcSign(pqc.keypair.secretKey, msg);
      const ok = pqcVerify(pqc.keypair.publicKey, msg, sig);
      mkdirSync(EVIDENCE, { recursive: true });
      writeFileSync(path.join(EVIDENCE, `fastexit-${id}-${receipt.inboxSeq}.json`), JSON.stringify({ receipt, mldsa87: bytesToHex(sig), lpPublicKey: bytesToHex(pqc.keypair.publicKey) }, null, 2));
      state.lpPaid[key] = { index: String(w.index), amount: String(tx.amount), paid: String(pay), payTx: res.transactionHash };
      save();
      console.log(`  ${c.g("ok")}  LP paid ${qor(pay)} to ${short(o.body.fastExit.payTo)} now (withdrawal #${w.index} of ${qor(tx.amount)} pending)  ${c.d(explorerTx(res.transactionHash))}`);
      console.log(c.d(`      ML-DSA-87 receipt from the LP ${ok ? "verifies" : "FAILS"}; LP collects #${w.index} with  bergwacht withdraw  after the window`));
      log({ kind: "tx", what: `LP pays fast exit ${qor(pay)} (withdrawal #${w.index})`, hash: res.transactionHash });
      paid++;
    }
    if (!paid) console.log(c.d("  no fast exits to pay"));
  },

  // ---------- sequencing and settlement ----------
  // Operator re-executes the inbox from the last accepted batch and submits the next batch;
  // the RDK signs its anchor with ML-DSA-87. Own rollup only: on a shared rollup the host batches.
  async batch() {
    if (shared()) throw new Error("on a shared rollup the host's operator batches; run  bergwacht watch  to follow it");
    const id = rollupId();
    const tx = await connect("operator");
    const parent = (await replayer(id).sync()).ledger;
    await waitBlocks(2);
    const plan = await planQledgerBatch(rest, { chainId: CHAIN, rollupId: id, submitter: tx.address, ledger: parent });
    if (!plan.entries.length) { console.log("inbox is empty: nothing to batch"); return; }
    const sealed = plan.entries.filter((e) => parseInstructionPost(e.payload)).length;
    const l2 = plan.entries.filter((e) => decodeQledgerTx(e.payload)).length;
    check(await tx.submitBatch(plan.input, { fee: "auto" }),
      `batch ${plan.input.batchIndex}: ${plan.entries.length} posts (${l2} L2 txs, ${sealed} sealed instructions), anchor signed with ML-DSA-87`);
    log({ kind: "batch", index: Number(plan.input.batchIndex), honest: true, posts: plan.entries.length, sealed, l2 });
  },

  // A dishonest operator: the same honest plan, one bit of the state root flipped. Own rollup only.
  async cheat() {
    if (shared()) throw new Error("cheat needs our own rollup (we cannot submit batches on a shared one)");
    const id = rollupId();
    const tx = await connect("operator");
    const parent = (await replayer(id).sync()).ledger;
    await waitBlocks(2);
    const plan = await planQledgerBatch(rest, { chainId: CHAIN, rollupId: id, submitter: tx.address, ledger: parent });
    if (!plan.entries.length) throw new Error("inbox is empty: post a payment first (bergwacht pay …)");
    const wrong = plan.input.stateRoot.slice();
    wrong[31] ^= 1;
    check(await tx.submitBatch({ ...plan.input, stateRoot: wrong }, { fee: "auto", anchor: "off" }), c.y(`batch ${plan.input.batchIndex}: published with a WRONG state root`));
    log({ kind: "batch", index: Number(plan.input.batchIndex), honest: false });
    console.log(c.d("  the operator's bond is now at stake: anyone may prove the root wrong during the challenge window"));
  },

  // Keyless, read-only: every batch submission (who, anchored or not) and every rejection with the
  // challenger and reward as the chain's events name them (#263, #264).
  async history() {
    const id = rollupId();
    const r = await rest.getRollup(id);
    const names = { operator: r.creator, watcher: hasAccount("watcher") ? addr("watcher") : undefined };
    const lines = historyLines(await batchHistory(rest, id), names);
    if (!lines.length) console.log("  no batches yet");
    for (const l of lines) console.log(l);
  },

  async status() {
    const id = rollupId();
    const r = await rest.getRollup(id);
    console.log(c.b(`rollup ${id}`) + `${shared() ? c.cy("  (shared: hosted by another operator)") : ""}  ${r.status.replace("ROLLUP_STATUS_", "").toLowerCase()}, ${r.settlementMode.replace("SETTLEMENT_MODE_", "").toLowerCase()}, challenge window ${r.challengeWindowSec ?? 3600} s`);
    console.log(`  operator ${r.creator}   stake ${qor(r.stakeAmount)}   stake-side pool ${qor(r.escrowBalance)}`);
    const inbox = await rest.getInbox(id);
    console.log(`  inbox: ${inbox.headSequence} posts, ${inbox.consumedSequence} settled in batches${shared() ? c.d(`  (ours since #${sinceSeq() + 1})`) : ""}`);
    const rp = replayer(id);
    const tip = await rp.sync();
    const all = await allBatches(id);
    const { show, hidden } = statusBatches(all, { shared: shared(), sinceSeq: sinceSeq() });
    if (hidden) console.log(c.d(`  … ${hidden} earlier batch${hidden === 1 ? "" : "es"} with our posts not shown (shared host: last ${show.length})`));
    for (const b of show) {
      const v = rp.verdicts.get(batchKey(b));
      const col = isFinal(b.status) ? c.g : isRejected(b.status) ? c.r : c.y;
      const ver = v?.rejected ? "" : v?.valid ? c.g(" ✓ re-executed") : v ? c.r(" ✗ FRAUD") : "";
      console.log(`  batch ${String(b.batchIndex).padStart(4)}  ${col(b.status.replace("BATCH_STATUS_", "").toLowerCase().padEnd(10))} ${String(b.txCount).padStart(3)} posts  inbox ${b.inboxStart}→${b.inboxEnd}  root ${b.stateRoot.slice(0, 12)}…${ver}`);
    }
    if (!all.length) console.log("  no batches yet");
    const pv = await rp.preview();
    console.log(c.b("  L2 balances") + c.d(` (replayed independently, incl. ${pv.entries.length} posts not yet in a batch)`));
    const locals = USERS.filter(hasAccount).map((u) => ({ role: u, accountId: bytesToHex(l2Keys(u).accountId), address: addr(u) }));
    for (const line of balanceLines({ accounts: pv.ledger.accounts(), links: pv.links, locals, qor, linked: c.g, unlinked: c.y })) console.log(line);
    const mine = Object.entries(tip.withdrawals).flatMap(([bi, ws]) => ws.filter((w) => ROLES.some((r) => hasAccount(r) && addr(r) === w.recipient)).map((w) => ({ bi, ...w })));
    if (mine.length) console.log(c.b("  our withdrawals") + "  " + mine.map((w) => `#${w.index} ${qor(w.amount)} in batch ${w.bi}`).join(", "));
    await solvency(rp, id);
  },

  // Pay our withdrawals from final batches on QoreChain with Merkle proofs, each from the
  // recipient's own wallet; a second try is refused. Withdrawals come from our own replay.
  async withdraw(onlyIndex) {
    const id = rollupId();
    const rp = replayer(id);
    const tip = await rp.sync();
    const byAddr = Object.fromEntries(ROLES.filter(hasAccount).map((r) => [addr(r), r]));
    const all = (await allBatches(id));
    const status = new Map(all.map((b) => [String(b.batchIndex), b.status]));
    let paid = 0, shown = false;
    for (const [bi, list] of Object.entries(tip.withdrawals)) {
      const ws = list.map((w) => ({ index: BigInt(w.index), recipient: w.recipient, amount: BigInt(w.amount) }));
      for (let i = 0; i < ws.length; i++) {
        const role = byAddr[ws[i].recipient];
        if (!role || (onlyIndex !== undefined && String(ws[i].index) !== String(onlyIndex))) continue;
        if (!isFinal(status.get(bi))) { console.log(c.y(`  withdrawal #${ws[i].index} (${qor(ws[i].amount)} → ${role}) is in batch ${bi}, ${status.get(bi)}: wait for the challenge window`)); continue; }
        const proof = qledgerWithdrawalProof(CHAIN, id, ws, i);
        const input = { rollupId: id, batchIndex: Number(bi), withdrawalIndex: ws[i].index, recipient: ws[i].recipient, denom: "uqor", amount: ws[i].amount, proof };
        const tx = await connect(role);
        const before = BigInt(await rest.getBalance(ws[i].recipient));
        let res;
        try { res = await tx.executeWithdrawal(input, { fee: "auto" }); } catch (e) { res = { code: -1, rawLog: e.message }; }
        if (res.code !== 0) {
          const msg = res.code === -1 ? res.rawLog : decodeRdkTxError({ code: res.code, codespace: res.codespace ?? "", rawLog: res.rawLog }).message;
          console.log(c.d(`  withdrawal #${ws[i].index}: not paid (${String(msg).split("\n")[0].slice(0, 100)})`));
          continue;
        }
        console.log(c.d(`  Merkle proof of withdrawal #${ws[i].index}: ${proof.length} hashes, checked by the chain against batch ${bi}'s withdrawals root`));
        check(res, `${role} withdraws #${ws[i].index}: ${qor(ws[i].amount)} from the rollup to ${short(ws[i].recipient)}`);
        const after = BigInt(await rest.getBalance(ws[i].recipient));
        console.log(`  ${role} on QoreChain: ${qor(before)} → ${c.g(qor(after))} ${c.d("(fee paid from the same account)")}`);
        paid++;
        if (!shown) {
          shown = true;
          try {
            const again = await tx.executeWithdrawal(input, { fee: "auto" });
            console.log(again.code === 0 ? c.r("  paid twice (should never happen)") : `  the same withdrawal again: ${c.g("REFUSED")} (${decodeRdkTxError({ code: again.code, codespace: again.codespace ?? "", rawLog: again.rawLog }).message})`);
          } catch (e) {
            console.log(`  the same withdrawal again: ${c.g("REFUSED")} by the chain (${e.message.split("\n")[0].slice(0, 120)})`);
          }
        }
      }
    }
    if (!paid) console.log(c.d("  nothing paid"));
  },

  // A portable settlement receipt anyone can check against QoreChain; saved to evidence/.
  async receipt(batchArg) {
    const id = rollupId();
    const bi = Number(batchArg ?? (await ourLastFinalBatch(id)));
    const r = await buildSettlementReceipt(rdk, id, bi);
    mkdirSync(EVIDENCE, { recursive: true });
    const out = path.join(EVIDENCE, `receipt-${id}-batch${bi}.json`);
    writeFileSync(out, JSON.stringify(r, null, 2));
    console.log(c.b(`settlement receipt: ${id} batch ${bi}`) + c.d(`  (saved to ${path.relative(ROOT, out)})`));
    console.log(`  state root ${r.stateRoot.slice(0, 24)}…  signed with ${r.algorithm} by ${r.creator.slice(0, 14)}…`);
    const v = await verifySettlementReceipt(r, { client: rdk });
    console.log(`  verified against the chain: ${v.valid ? c.g("VALID") : c.r("NOT VALID")}`);
    for (const [k, ok] of Object.entries(v.checks)) console.log(`    ${ok ? c.g("✓") : c.r("✗")} ${k}`);
    const forged = { ...r, stateRoot: r.stateRoot.slice(0, -1) + (r.stateRoot.endsWith("0") ? "1" : "0") };
    const vf = await verifySettlementReceipt(forged, { client: rdk });
    console.log(`  one hex digit of the root changed: ${vf.valid ? c.r("VALID (should not happen)") : c.g("NOT VALID")}`);
    log({ kind: "receipt", batch: bi, valid: v.valid, forgedValid: vf.valid });
  },

  // Verify any receipt file, trusting nothing in it.
  async verify(file) {
    if (!file) throw new Error("usage: bergwacht verify <receipt.json>");
    const { readFileSync } = await import("node:fs");
    const r = JSON.parse(readFileSync(file, "utf8"));
    const { value: v, error, transportFailed } = await trackTransport(() => verifySettlementReceipt(r, { client: rdk }), { probe: NODE_INFO });
    const st = classifyCheck({ valid: v?.valid, transportFailed });
    console.log(`${path.basename(file)}: ${statusColor(st)(statusWord(st))}`);
    if (st === "unreachable") console.log("  the chain could not be reached; nothing was checked");
    else if (!v) console.log(`  ${c.r("✗")} ${error.message}`);
    else for (const [k, ok] of Object.entries(v.checks)) console.log(`  ${ok ? c.g("✓") : c.r("✗")} ${k}`);
    process.exitCode = statusExit(st);
  },

  // ---------- confidentiality ----------
  // The auditor opens every sealed instruction in the inbox and reconciles it with its L2 tx.
  // --iso20022 [file|-]: the same rows as an ISO 20022 camt.054 notification per user account.
  async audit(...args) {
    if (args[0] === "--invoice") {
      const [, ref, who, qorDue] = args;
      if (args.length !== 4) throw new Error("usage: bergwacht audit --invoice <RF> <payee> <QOR>");
      if (!rfValid(ref)) throw new Error("invoice reference must be a valid ISO 11649 RF");
      const payee = USERS.includes(who) ? bytesToHex(l2Keys(who).accountId) : who.toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(payee)) throw new Error("payee must be ana, ben, or a hex L2 account ID");
      return auditRows(0, undefined, undefined, { ref: rfCompact(ref), payee, amount: parseQor(qorDue) });
    }
    const { range: [fromArg, toArg], iso: xmlOut } = auditArgs(args);
    const say = console.log;
    if (xmlOut === "-") console.log = (...a) => console.error(...a); // stdout carries the XML only
    try {
      return await auditRows(fromArg, toArg, xmlOut);
    } finally {
      console.log = say;
    }
  },

  // What the public sees: the same inbox, read without any key.
  async peek(fromArg, toArg) {
    const id = rollupId();
    const inbox = await rest.getInbox(id);
    const entries = await entriesBetween(id, Number(fromArg ?? sinceSeq()), Number(toArg ?? inbox.headSequence));
    console.log(c.b(`public view of ${id}: what anyone reading QoreChain sees`));
    for (const e of entries) {
      const s = parseInstructionPost(e.payload);
      const t = decodeQledgerTx(e.payload);
      if (s) console.log(`  #${String(e.seq).padStart(3)}  ${c.cy("sealed instruction")}  ${e.payload.length} B, ML-KEM-1024 to ${s.members.length} keys, for L2 tx ${short(bytesToHex(s.txHash))}  ${c.d(bytesToHex(e.payload.slice(-24)))}`);
      else if (t) console.log(`  #${String(e.seq).padStart(3)}  L2 tx ${short(bytesToHex(l2TxHash(e.payload)))}  ${qor(t.amount)} ${t.to ? `→ L2 ${short(bytesToHex(t.to))}` : `→ withdraw ${short(t.recipient)}`}  nonce ${t.nonce}`);
      else if (e.poster.startsWith("deposit:")) console.log(`  #${String(e.seq).padStart(3)}  deposit from ${short(e.poster.slice(8))}`);
      else if (isLinkPost(e.payload)) console.log(`  #${String(e.seq).padStart(3)}  link: wallet ${short(e.poster)} ↔ an L2 account (ML-DSA-44)`);
      else console.log(`  #${String(e.seq).padStart(3)}  other post (${e.payload.length} B) — ignored by execution`);
    }
  },

  // Crypto-agility drill: the auditor rotates its ML-KEM-1024 key on chain. New instructions are
  // sealed to the new key (payers read the registry); old ones still open with the archived key;
  // the watchtower flags any payment sealed to the retired key after the rotation.
  async rotate(role = "auditor") {
    if (!["auditor", ...USERS].includes(role)) throw new Error("usage: bergwacht rotate [auditor|ana|ben]");
    const oldFp = bytesToHex(kemKeyFingerprint(kemKeys(role).publicKey));
    rotateKemSeed(role);
    const fresh = kemKeys(role);
    const tx = await connect(role);
    const res = check(await tx.registerKemKey({ publicKey: fresh.publicKey }, { fee: "auto" }), `${role}: ML-KEM-1024 key rotated  ${c.d(`${oldFp.slice(0, 12)}… → ${bytesToHex(kemKeyFingerprint(fresh.publicKey)).slice(0, 12)}…`)}`);
    const on = await rest.getKemKey(addr(role));
    console.log(`  registry now serves ${bytesToHex(kemKeyFingerprint(on.publicKey)).slice(0, 12)}… since block ${on.registeredHeight}; the old key is archived locally for old instructions`);
    state.rotations ??= [];
    state.rotations.push({ role, oldFp, newFp: bytesToHex(kemKeyFingerprint(fresh.publicKey)), height: res.height });
    save();
  },

  // Open ONE payment for a regulator: a ticket with that envelope's content key only.
  async disclose(...args) {
    const f = flags(args);
    const seq = Number(f._[0]);
    if (!seq) throw new Error('usage: bergwacht disclose <inbox-seq> [--as auditor|ana|ben] [--note "…"]');
    const id = rollupId();
    const role = f.as ?? "auditor";
    const [e] = await entriesBetween(id, seq - 1, seq);
    const t = makeTicket({ chainId: CHAIN, rollupId: id, seq, payload: e.payload, member: addr(role), decapsulationKey: kemKeys(role).secretKey, issuer: addr(role), note: f.note });
    mkdirSync(EVIDENCE, { recursive: true });
    const out = path.join(EVIDENCE, `ticket-${id}-${seq}.json`);
    writeFileSync(out, JSON.stringify(t, null, 2));
    console.log(c.b(`disclosure ticket for post #${seq}`) + c.d(`  (${path.relative(ROOT, out)})`));
    console.log(`  issued by ${role}; opens this one payment only: content key ${short(t.contentKey)}, no ML-KEM secret key leaves ${role}`);
    console.log(c.d(`  hand it over; anyone checks it with: bergwacht check-ticket ${path.relative(ROOT, out)}`));
    log({ kind: "ticket", seq, by: role });
  },

  // Check a disclosure ticket against QoreChain, trusting nothing in it but the key.
  async "check-ticket"(file) {
    if (!file) throw new Error("usage: bergwacht check-ticket <ticket.json>");
    const { readFileSync } = await import("node:fs");
    const t = JSON.parse(readFileSync(file, "utf8"));
    const { value: r, error, transportFailed } = await trackTransport(async () => {
      const [sealedEntry, nextEntry] = await entriesBetween(t.rollupId, t.seq - 1, t.seq + 1);
      return checkTicket(t, sealedEntry, nextEntry);
    }, { probe: NODE_INFO });
    const st = classifyCheck({ valid: r?.valid, transportFailed });
    console.log(c.b(`ticket for ${t.rollupId} post #${t.seq}: ${statusColor(st)(statusWord(st))}`));
    if (!r) {
      console.log(st === "unreachable" ? "  the chain could not be reached; nothing was checked" : `  ${c.r("✗")} ${error.message}`);
      process.exitCode = statusExit(st);
      return;
    }
    for (const [k, ok] of Object.entries(r.checks)) console.log(`  ${ok ? c.g("✓") : c.r("✗")} ${k}`);
    if (r.body) {
      console.log(c.b("  disclosed:") + ` ${r.body.ref || "no ref"} · ${r.body.payer} → ${r.body.payee} · ${qor(r.body.amount)} (${r.body.kind})`);
      if (r.body.memo) console.log(`  “${r.body.memo}”`);
      console.log(c.d(`  sealed to: ${r.recipients.map(short).join(", ")}; every other payment stays sealed`));
    }
    process.exitCode = statusExit(st);
  },

  // Q-Day drill: assume secp256k1 is broken and Mallory holds Ana's classical key.
  async qday() {
    const ana = loadAccount("ana");
    const id = state.rollupId;
    console.log(c.r(c.b("▸ Q-Day: secp256k1 is broken. Mallory recovered Ana's classical private key.")));
    const classical = await signerFromEnv({ QORE_MNEMONIC: ana.mnemonic });
    const [acc] = await classical.getAccounts();
    const mallory = await SigningStargateClient.connectWithSigner(rdk.network.endpoints.rpc, classical, { registry: createRdkRegistry(), gasPrice: GasPrice.fromString("0.15uqor") });
    const before = await rest.getBalance(acc.address);
    const fee = { amount: [{ denom: "uqor", amount: "60000" }], gas: "600000" };
    const tries = [
      ["drain Ana's wallet: send 2 QOR to Mallory", [{ typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: { fromAddress: acc.address, toAddress: addr("watcher"), amount: [{ denom: "uqor", amount: "2000000" }] } }]],
    ];
    if (id) {
      const fake = signQledgerTx({ chainId: CHAIN, rollupId: id, ...qledgerKeypairFromSeed(new Uint8Array(32).fill(7)), nonce: 0, to: l2Keys("ben").accountId, amount: 1 });
      tries.push([`post to the rollup inbox as Ana (${id})`, [postRollupDataMsg({ poster: acc.address, rollupId: id, data: encodeQledgerTx(fake) })]]);
    }
    const results = [];
    for (const [what, msgs] of tries) {
      try {
        const r = await mallory.signAndBroadcast(acc.address, msgs, fee, "q-day drill");
        console.log(r.code === 0 ? c.r(`  ✗ ${what}: ACCEPTED (should never happen)`) : `  ${c.g("✓ refused")}  ${what}: code ${r.code} ${r.rawLog?.slice(0, 120)}`);
        results.push({ what, refused: r.code !== 0 });
      } catch (e) {
        const m = /Log: (.*)$/.exec(e.message)?.[1] ?? e.message;
        console.log(`  ${c.g("✓ refused")}  ${what}`);
        console.log(c.d(`      chain: ${m.slice(0, 170)}`));
        results.push({ what, refused: true, reason: m.slice(0, 200) });
      }
    }
    const after = await rest.getBalance(acc.address);
    console.log(`  Ana's balance: ${qor(before)} → ${qor(after)} ${before === after ? c.g("(untouched, not even a fee)") : ""}`);
    // Inside the rollup: L2 accounts are ML-DSA-44 only; a classical key cannot sign for them at all.
    const forged = signQledgerTx({ chainId: CHAIN, rollupId: id ?? "x", ...qledgerKeypairFromSeed(new Uint8Array(32).fill(9)), nonce: 0, to: l2Keys("ben").accountId, amount: 1 });
    const stolen = { ...forged, publicKey: l2Keys("ana").publicKey };
    console.log(`  ${c.g("✓")} inside the rollup: a transfer from Ana's L2 account without her ML-DSA-44 key verifies: ${verifyQledgerTx(stolen, CHAIN, id ?? "x") ? c.r("yes") : c.g("no")}; execution skips it`);
    console.log(c.d("  Ana's sealed instructions stay sealed too: they use ML-KEM-1024, not the classical key."));
    log({ kind: "qday", results, balanceUntouched: before === after });
  },

  // ---------- EVM: BergwachtSettlement ----------
  // Fund the unified EVM account, register its ML-DSA-87 key (proof of possession), show its window.
  async "evm-setup"(amount = "10") {
    const acc = await settler();
    console.log(c.b(`EVM settler ${acc.evm}  (${acc.cosmos})`));
    const have = BigInt(await rest.getBalance(acc.cosmos).catch(() => "0"));
    if (have < 3_000_000n) {
      const w = await wallet("operator");
      const res = await w.bankSend(acc.cosmos, [{ denom: "uqor", amount: String(toUqor(amount)) }], { fee: "auto" });
      console.log(`  ${c.g("ok")}  operator → settler ${amount} QOR  ${c.d(explorerTx(res.transactionHash))}`);
      log({ kind: "tx", what: `operator → EVM settler ${amount} QOR`, hash: res.transactionHash });
      await waitBlocks(2);
    } else console.log(`  balance ${qor(have)}`);
    const h = await registerPqc(acc);
    console.log(h ? `  ${c.g("ok")}  ML-DSA-87 key registered with proof of possession  ${c.d(explorerTx(h))}` : "  ML-DSA-87 key already registered");
    if (h) log({ kind: "tx", what: "EVM settler registers its ML-DSA-87 key (proof of possession)", hash: h });
    const w = await windowStatus(acc);
    console.log(`  EVM window: ${w.found ? (w.live ? c.g("live") : "closed") : "none"}`);
  },

  // Deploy through a short window opened by a hybrid-signed native tx.
  async deploy() {
    const acc = await settler();
    if (acc.contract) { console.log(`already deployed: ${acc.contract}`); return; }
    const art = ARTIFACT();
    const h = await openWindow(acc, { blocks: 300, maxTxs: 1, maxValueUqor: 800_000 });
    console.log(`  ${c.g("ok")}  EVM window opened (300 blocks, 1 tx, 0.8 QOR incl. fees), hybrid-signed  ${c.d(explorerTx(h))}`);
    log({ kind: "tx", what: "open EVM window for the deploy (hybrid-signed, 1 tx)", hash: h });
    await waitBlocks(3);
    const wc = walletFor(acc);
    const hash = await wc.deployContract({ abi: art.abi, bytecode: art.bytecode, args: [CHAIN] });
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error(`deploy reverted: ${hash}`);
    saveSettler({ contract: rc.contractAddress, deployTx: hash });
    console.log(`  ${c.g("ok")}  BergwachtSettlement deployed at ${c.b(rc.contractAddress)}  ${c.d(`evm tx ${hash}`)}`);
    log({ kind: "evm", what: "deploy BergwachtSettlement", hash, contract: rc.contractAddress });
  },

  // Attest the anchor of a batch on the EVM: pqcKeyStatus + pqcVerify inside the contract.
  async settle(batchArg) {
    const id = rollupId();
    const acc = await settler();
    if (!acc.contract) throw new Error("deploy first: bergwacht deploy");
    const art = ARTIFACT();
    const bi = Number(batchArg ?? (await ourLastFinalBatch(id)));
    assertFinal(bi, await rest.getBatch(id, bi).catch(() => null)); // T16: never attest a batch inside its challenge window
    const r = await buildSettlementReceipt(rdk, id, bi);
    const creatorEvm = qorToEvm(r.creator);
    const args = attestArgs(r, creatorEvm);
    // dry run first: the contract checks the ML-DSA-87 signature in an eth_call, for free
    await publicClient.simulateContract({ address: acc.contract, abi: art.abi, functionName: "attest", args, account: acc.evm });
    console.log(`  ${c.g("✓")} eth_call: the contract accepts batch ${bi}'s anchor (ML-DSA-87 via pqcVerify, key via pqcKeyStatus)`);
    const forged = [...args]; forged[3] = `0x${r.stateRoot.slice(0, -1)}${r.stateRoot.endsWith("0") ? "1" : "0"}`;
    try { await publicClient.simulateContract({ address: acc.contract, abi: art.abi, functionName: "attest", args: forged, account: acc.evm }); console.log(c.r("  forged root accepted (should not happen)")); }
    catch (e) { console.log(`  ${c.g("✓")} the same anchor with one hex digit of the root changed: ${c.g("REVERTED")} (${e.shortMessage ?? "BadAnchorSignature"})`); }
    const h = await openWindow(acc, { blocks: 300, maxTxs: 2, maxValueUqor: 1_600_000, allowedTargets: [acc.contract] });
    console.log(`  ${c.g("ok")}  scoped EVM window: only ${short(acc.contract)}, 2 txs  ${c.d(explorerTx(h))}`);
    log({ kind: "tx", what: `open scoped EVM window (only ${acc.contract}, 2 txs)`, hash: h });
    await waitBlocks(3);
    const hash = await walletFor(acc).writeContract({ address: acc.contract, abi: art.abi, functionName: "attest", args, gas: 1_500_000n });
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error(`attest reverted: ${hash}`);
    console.log(`  ${c.g("ok")}  ${id} batch ${bi} settled on the EVM: root ${short(r.stateRoot)}  ${c.d(`evm tx ${hash}, gas ${rc.gasUsed}`)}`);
    log({ kind: "evm", what: `attest ${id} batch ${bi}`, hash, gas: String(rc.gasUsed) });
    state.evmSettled = { batch: bi, creator: creatorEvm, layerId: r.layerId, root: r.stateRoot };
    save();
  },

  // Read-only proof (no key, no tx): the contract accepts the real anchor, refuses a one-bit-forged root, and stores the same root.
  async "check-settlement"(rollup, batchArg) {
    if (!rollup || batchArg === undefined || !/^\d+$/.test(batchArg)) throw new Error("usage: bergwacht check-settlement <rollup-id> <batch>");
    const bi = Number(batchArg);
    const file = path.join(DIR, "settler.json"); // read directly: settler() would create a key
    const fromFile = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).contract : null;
    const onchain = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "evidence", "ONCHAIN.md");
    const address = fromFile ?? (existsSync(onchain) ? contractFromOnchain(readFileSync(onchain, "utf8")) : null);
    if (!address) throw new Error("no deployed BergwachtSettlement found (settler.json or evidence/ONCHAIN.md)");
    assertFinal(bi, await rest.getBatch(rollup, bi).catch(() => null));
    const r = await buildSettlementReceipt(rdk, rollup, bi);
    const args = attestArgs(r, qorToEvm(r.creator));
    const from = "0x0000000000000000000000000000000000000000"; // eth_call needs no signature
    const res = await checkSettlement({ client: publicClient, address, abi: ARTIFACT().abi, args, from });
    console.log(`  contract ${address}   ${rollup} batch ${bi} (final)   root ${short(r.stateRoot)}   read-only eth_call, no key, no tx`);
    console.log(res.accepted ? `  ${c.g("✓")} accepted: the contract takes the real anchor (ML-DSA-87 via pqcVerify)` : `  ${c.r("✗")} real anchor refused: ${res.acceptError}`);
    console.log(res.forgedRevertedAsExpected ? `  ${c.g("✓")} forged: reverts BadAnchorSignature (one bit of the root flipped)` : `  ${c.r("✗")} forged root: ${res.forgedReverted ? `reverted with ${res.forgedError}, not BadAnchorSignature` : "ACCEPTED (should not happen)"}`);
    console.log(!res.stored ? `  ${c.y("-")} stored root: none yet (batch not attested on this contract; run bergwacht settle)`
      : res.storedMatches ? `  ${c.g("✓")} stored root ${short(res.storedRoot)} equals the chain's root` : `  ${c.r("✗")} stored root ${short(res.storedRoot)} differs from the chain's ${short(`0x${r.stateRoot}`)}`);
    if (!res.accepted || !res.forgedRevertedAsExpected || (res.stored && !res.storedMatches)) process.exitCode = 1;
  },

  // Prove an L2 balance to the contract: a qledger-v1 witness against the attested root.
  async prove(user = "ben", atLeastArg) {
    const id = rollupId();
    const acc = await settler();
    if (!acc.contract || !state.evmSettled) throw new Error("run  bergwacht deploy  and  bergwacht settle  first");
    const art = ARTIFACT();
    const { batch, creator, layerId, root } = state.evmSettled;
    const tip = await replayer(id).sync();
    const ledger = tip.ledgerAt.get(batch);
    if (!ledger) throw new Error(`no replayed state for batch ${batch}`);
    if (bytesToHex(ledger.root()) !== root.toLowerCase()) throw new Error("our replayed root differs from the attested one");
    const k = l2Keys(user);
    const w = ledger.witness(k.accountId);
    const atLeast = BigInt(atLeastArg ? toUqor(atLeastArg) : w.balance);
    const args = [creator, layerId, BigInt(batch), `0x${bytesToHex(w.id)}`, w.balance, w.nonce, `0x${bytesToHex(w.bitmap)}`, w.siblings.map((x) => `0x${bytesToHex(x)}`), atLeast];
    const calc = await publicClient.readContract({ address: acc.contract, abi: art.abi, functionName: "accountRoot", args: [args[3], w.balance, w.nonce, args[6], args[7]] });
    console.log(`  contract recomputes the state root from ${user}'s witness (${w.siblings.length} siblings, SHA-256 depth 256): ${calc.slice(2) === root.toLowerCase() ? c.g("matches the attested root") : c.r("MISMATCH")}`);
    const bad = [...args]; bad[4] = w.balance + 1_000_000n;
    try { await publicClient.simulateContract({ address: acc.contract, abi: art.abi, functionName: "proveBalance", args: bad, account: acc.evm }); console.log(c.r("  inflated balance accepted (should not happen)")); }
    catch { console.log(`  ${c.g("✓")} claiming 1 QOR more than ${user} has: ${c.g("REVERTED")}`); }
    const hash = await walletFor(acc).writeContract({ address: acc.contract, abi: art.abi, functionName: "proveBalance", args, gas: 1_500_000n });
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error(`proveBalance reverted: ${hash}`);
    console.log(`  ${c.g("ok")}  proven on the EVM: ${user} held ${qor(w.balance)} (≥ ${qor(atLeast)}) in ${id} batch ${batch}  ${c.d(`evm tx ${hash}, gas ${rc.gasUsed}`)}`);
    log({ kind: "evm", what: `proveBalance ${user} ≥ ${atLeast}`, hash, gas: String(rc.gasUsed) });
  },

  // Network health board: re-execute every active based qledger-v1 rollup on the testnet.
  async board(...args) {
    const idHash = (x) => Buffer.from(sha256(new TextEncoder().encode(x))).toString("hex");
    const f = flags(args);
    const maxPosts = Number(f["max-posts"] ?? 6000);
    const jobs = Number(f.jobs ?? 3);
    if (f.jobs === true || !Number.isInteger(jobs) || jobs < 1 || jobs > 8) throw new Error("usage: --jobs <1–8>");
    const tip = await rest.getLatestHeight();
    const all = (await rest.listRollups()).filter((r) => /^(ROLLUP_STATUS_)?ACTIVE$/i.test(r.status));
    if (f.coverage || f.only) return boardCoverage({ f, all, tip, jobs, idHash });
    console.log(c.b(`Bergwacht network board: ${all.length} active rollups, our watchtower re-executes every based one whose history the node still serves (up to ${maxPosts} posts)`));
    const rows = await scanBoardRows(all, jobs, async (r) => {
      const row = { rollup: r.rollupId, idHash: idHash(r.rollupId) };
      try {
        const inbox = await rest.getInbox(r.rollupId);
        if (inbox.sequencing !== "based") return { ...row, note: "not based (zk/private): skipped" };
        row.posts = inbox.headSequence;
        row.lag = inbox.headSequence - inbox.consumedSequence;
        if (inbox.headSequence > maxPosts) return { ...row, note: `>${maxPosts} posts: skipped (use --max-posts)` };
        const rp = new Replayer(r.rollupId, { prepareProofs: false });
        const checkpoint = rp.final.lastSubmittedAt;
        await rp.sync();
        const active = rp.batches.filter((b) => !isRejected(b.status));
        const last = active.reduce((height, b) => Math.max(height, b.submittedAt), 0);
        let verified = 0, fraud = 0;
        for (const batch of active) {
          const verdict = rp.verdicts.get(batchKey(batch));
          if (verdict?.valid === false) fraud++;
          else if (verdict?.valid === true || (isFinal(batch.status) && batch.submittedAt <= checkpoint)) verified++;
        }
        if (verified + fraud < active.length) return { ...row, note: "batch history changed: re-run the board" };
        Object.assign(row, {
          batches: active.length, verified, fraud, rejected: rp.batches.length - active.length,
          lastBatchAgo: last ? Math.max(0, tip - last) : null, ok: fraud === 0,
        }, boardRoot(active, rp.final.batchIndex));
      } catch (e) {
        row.note = /no longer holds/.test(e.message) ? "history pruned by the node: cannot re-execute from genesis" : e.message.split(r.rollupId).join("<rollup>").slice(0, 80);
      }
      return row;
    });
    for (const row of rows) {
      const txt = boardStatus(row), st = row.fraud ? c.r(txt) : row.batches && !row.note ? c.g(txt) : c.d(txt);
      console.log(`  ${row.rollup.padEnd(24)} ${String(row.posts ?? "").padStart(6)} posts  lag ${String(row.lag ?? "").padStart(4)}  ${st}`);
    }
    if (f.compare) {
      if (f.compare === true) throw new Error("usage: bergwacht board --compare <file>");
      const live = { rows: anonymizeBoardRows(rows) };
      const res = compareBoard(JSON.parse(readFileSync(f.compare, "utf8")), live);
      console.log(formatCompare(res));
      process.exitCode = res.ok ? 0 : 1;
      return; // read-only: the committed snapshot is not rewritten
    }
    mkdirSync(EVIDENCE, { recursive: true });
    // Other teams' rollup ids stay out of the repo: the committed snapshot names only ours and the
    // shared host; anyone reproduces the full table with this read-only command.
    writeFileSync(path.join(EVIDENCE, "network-board.json"), JSON.stringify({ at: new Date().toISOString(), height: tip, ids: BOARD_IDS_NOTE, rows: anonymizeBoardRows(rows) }, null, 2) + "\n");
    const checked = rows.filter((x) => x.verified !== undefined);
    console.log(c.d(`  ${checked.length} rollups re-executed, ${checked.reduce((n, x) => n + x.verified, 0)} batches verified, ${checked.reduce((n, x) => n + (x.fraud ?? 0), 0)} fraudulent; saved evidence/network-board.json`));
    log({ kind: "board", rollups: checked.length, batches: checked.reduce((n, x) => n + x.verified, 0), fraud: checked.reduce((n, x) => n + (x.fraud ?? 0), 0) });
  },

  // Write evidence/ONCHAIN.md from the event log: every transaction this machine sent, with links.
  async evidence() {
    const { readFileSync, existsSync } = await import("node:fs");
    const { LOG_FILE } = await import("../src/lib.mjs");
    const evs = existsSync(LOG_FILE()) ? readFileSync(LOG_FILE(), "utf8").trim().split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
    const acc = await settler().catch(() => null);
    // Times come from the chain (block time), not from when the event was logged.
    const { evidenceRows, evidenceTables, onchainMarkdown, fetchChainTimes } = await import("../src/evidence.mjs");
    const rollups = {}; // hash → rollup ids its messages name, read from the chain with the times
    const times = await fetchChainTimes(evs.filter((e) => e.hash).map((e) => e.hash), {
      rest: rdk.network.endpoints.rest, rollups,
      evm: async (h) => { const rc = await publicClient.getTransactionReceipt({ hash: h }); return new Date(Number((await publicClient.getBlock({ blockNumber: rc.blockNumber })).timestamp) * 1000).toISOString(); },
    });
    const rows = evidenceRows(evs, times);
    const unresolved = new Set(evs.filter((e) => e.hash && !times[e.hash]).map((e) => e.hash)).size;
    if (unresolved) console.error(`evidence: ${unresolved} tx time(s) not read from the chain; those rows say "(logged)". Regenerate with the chain reachable.`);
    const accounts = ROLES.filter(hasAccount).map((r) => `| ${r} | \`${addr(r)}\` |`);
    if (acc) accounts.push(`| settler (EVM, unified) | \`${acc.cosmos}\` / \`${acc.evm}\` |`);
    const md = onchainMarkdown({
      rollupId: state.rollupId, shared: state.shared, sinceSeq: sinceSeq(), contract: acc?.contract, deployTx: acc?.file?.deployTx,
      accounts, tables: evidenceTables(evs, times, rollups, state.rollupId), signedWith: "secp256k1 + ML-DSA-87",
      extra: existsSync(path.join(EVIDENCE, "ONCHAIN-fast-exits.md")) ? readFileSync(path.join(EVIDENCE, "ONCHAIN-fast-exits.md"), "utf8") : "",
    });
    mkdirSync(EVIDENCE, { recursive: true });
    writeFileSync(path.join(EVIDENCE, "ONCHAIN.md"), md);
    console.log(`evidence/ONCHAIN.md: ${rows.length} entries`);
  },

  // ---------- watchtower ----------
  // Runs all day as the watcher account: for every new batch it (1) re-executes the inbox with the
  // chain's own rule and challenges a wrong root with a fraud proof, and (2) checks that every L2
  // payment carries a sealed instruction bound to it and addressed to the auditor's on-chain key.
  async watch(...args) {
    const f = flags(args);
    const id = rollupId();
    const observe = Boolean(f.observe);
    if (observe && f.takeover !== undefined) throw new Error("--observe cannot be combined with --takeover");
    const stallBlocks = f.takeover === undefined ? undefined : Number(f.takeover === true ? 120 : f.takeover);
    if (stallBlocks !== undefined && !(Number.isInteger(stallBlocks) && stallBlocks > 0)) throw new Error("usage: --takeover <blocks>, a positive whole number");
    const tx = observe ? null : await connect("watcher");
    const rp = observe ? new Replayer(id, { prepareProofs: false }) : replayer(id);
    const auditorKey = !observe && hasAccount("auditor") ? await rest.getKemKey(addr("auditor")).catch(() => undefined) : undefined;
    const auditorFp = auditorKey ? bytesToHex(kemKeyFingerprint(auditorKey.publicKey)) : undefined;
    const quiet = Boolean(f.quiet);
    const alerts = watchAlerts(id);
    const title = observe ? "observer" : `watchtower ${tx.address}`;
    console.log(c.b(`${title} on ${id}`) + c.d(`  (independent re-execution every ${f.interval ?? 4}s; Ctrl-C to stop)`));
    log({ kind: "watch-start", watcher: tx?.address, rollup: id, ...(observe ? { mode: "observe" } : {}) });
    let before = 0n;
    const challenger = observe ? null : makeChallenger({
      keyOf: batchKey, isRejected, isFinal, fetchBatch: (i) => rest.getBatch(id, i),
      send: async (b, v) => {
        before = BigInt(await rest.getBalance(tx.address));
        const seen = eventAt.get(`${b.batchIndex}@${b.submittedAt}`);
        const res = await tx.challengeBatch({ rollupId: id, batchIndex: BigInt(b.batchIndex), proof: v.proof }, { fee: "auto" });
        check(res, `challenge batch ${b.batchIndex}: the chain re-executes it` + (seen ? c.d(`  (${Date.now() - seen} ms after the event, block ${res.height})`) : ""));
      },
      onResult: async (b, r) => {
        if (r.kind === "sent") {
          const after = BigInt(await rest.getBalance(tx.address));
          console.log(`    batch ${b.batchIndex}: operator bond slashed (half burned, half to us); watchtower ${qor(before)} → ${c.g(qor(after))}`);
          log({ kind: "challenge", index: b.batchIndex, reward: String(after - before) });
        } else if (r.kind === "byOther") { console.log(c.g(`    batch ${b.batchIndex}: ${r.reason}`)); log({ kind: "challenge", index: b.batchIndex, reward: "0", by: "another watchtower" }); }
        else if (r.kind === "failed") console.log(c.r(`    batch ${b.batchIndex}: challenge failed: ${r.error.slice(0, 200)}; retrying after each sync while the window is open`));
        else console.log(c.y(`    batch ${b.batchIndex}: not challenging: ${r.reason}`));
      },
    });
    const eventAt = new Map(); // `${batchIndex}@${height}` → when the WebSocket event arrived (indices are reused)
    const mismatchedRoots = (v) => [!v.stateOk && "state root", !v.withdrawalsOk && "withdrawals root"].filter(Boolean).join(" and ");
    const onBatch = async (b, v, fresh) => {
      const tag = `batch ${b.batchIndex}`;
      if (v.rejected) {
        const stateRoots = v.stateOk === false ? `, published root ${short(b.stateRoot)} ≠ honest ${short(v.honestRoot)}` : "";
        const why = v.valid === false ? `: our replay agrees, ${mismatchedRoots(v)} mismatch${stateRoots}`
          : v.valid === true ? c.y(": our replay found this batch HONEST") : "";
        console.log(`  ${tag}: ${c.r(b.status)}${c.d(why)}${v.valid === false && !observe ? c.d(" (another watchtower challenged first)") : ""}`);
        if (v.proof) console.log(c.d(`    our fraud proof ${v.proof.length} B, local check: ${v.proofChecks ? "holds" : "FAILS"}`));
        log({ kind: "batch-status", index: b.batchIndex, status: b.status });
        return;
      }
      if (!fresh) {
        console.log(`  ${tag} is now ${isFinal(b.status) ? c.g(b.status) : b.status}`);
        log({ kind: "batch-status", index: b.batchIndex, status: b.status });
        return;
      }
      if (v.valid) {
        const ours = observe ? 0 : v.entries.filter((e) => ROLES.some((r) => hasAccount(r) && e.poster.replace(/^deposit:/, "") === addr(r))).length;
        if (!quiet || ours) console.log(`  ${tag}: ${v.entries.length} posts re-executed, root ${short(b.stateRoot)} ${c.g("matches")}${ours ? c.cy(`  (${ours} of ours)`) : ""}`);
        log({ kind: "verified", index: b.batchIndex, posts: v.entries.length, ours });
      } else {
        console.log(`  ${tag}: ${mismatchedRoots(v)} mismatch  ${c.r("FRAUD")}`);
        if (!v.stateOk) console.log(`    published root ${c.r(short(b.stateRoot))}, replayed root ${c.g(short(v.honestRoot))}`);
        if (v.proof) console.log(c.d(`    fraud proof ${v.proof.length} B, local check: ${v.proofChecks ? "holds" : "FAILS"}`));
        alerts.roots(b, v, fresh);
        await challenger?.handle(b, v);
        return;
      }
      if (observe) return;
      // confidentiality coverage of OUR payments, without decrypting anything
      const { pairs, unbound, bareTxs } = pairInstructions(v.entries, { executed: v.executed, links: v.links });
      const mine = (p) => ROLES.some((r) => hasAccount(r) && p.poster === addr(r));
      const P = pairs.filter(mine), U = unbound.filter(mine), B = bareTxs.filter(mine);
      if (!P.length && !U.length && !B.length) return;
      const cur = hasAccount("auditor") ? await rest.getKemKey(addr("auditor")).catch(() => undefined) : undefined;
      const curFp = cur ? bytesToHex(kemKeyFingerprint(cur.publicKey)) : auditorFp;
      const retired = new Set((state.rotations ?? []).filter((r) => r.role === "auditor").map((r) => r.oldFp));
      const stale = P.filter((p) => !p.post.fingerprints.includes(curFp) && p.post.fingerprints.some((f) => retired.has(f)) && cur && Number(v.entries[p.i].height) >= cur.registeredHeight);
      const toAuditor = curFp ? P.filter((p) => p.post.fingerprints.includes(curFp)).length : P.length;
      const line = `${P.length}/${P.length + B.length} of our payments sealed and bound, ${toAuditor} open to the auditor's current key${stale.length ? `, ${stale.length} STALE (sealed to a retired key after rotation)` : ""}`;
      const warn = U.length || B.length || toAuditor < P.length;
      console.log(`    ${warn ? c.y(line) : c.g(line)}${U.length ? c.y(`; unbound: ${U.map((u) => u.reason).join("; ")}`) : ""}`);
      log({ kind: "coverage", index: b.batchIndex, sealed: P.length, bare: B.length, unbound: U.length, toAuditor, stale: stale.length });
    };
    // Escape hatch (--takeover <blocks>): if posts wait longer than that and no wrong batch is
    // standing, the watchtower bonds itself and submits the batch its own replay computed.
    let lastReason = "";
    const escape = async (tip, d) => {
      if (!d.takeOver) {
        const r = d.reason.replace(/\d+ more blocks/, "time left");
        if (r !== lastReason) console.log(c.d(`  escape hatch: ${d.reason}`));
        lastReason = r;
        return;
      }
      console.log(c.y(`  escape hatch: ${d.reason}: the watchtower batches instead of the operator`));
      const params = await rest.getParams();
      const have = BigInt((await rest.getSubmitterBond(id, tx.address).catch((e) => { if (isRestNotFound(e)) return { amount: "0" }; throw e; })).amount);
      if (have < BigInt(params.minSubmitterBond)) {
        check(await tx.bondRollupSubmitter({ rollupId: id, amount: (BigInt(params.minSubmitterBond) - have).toString() }, { fee: "auto" }),
          `watchtower bonds as a submitter (${qor(BigInt(params.minSubmitterBond) - have)})`);
      }
      // build only on the exact state we verified: the chain must have consumed what our tip did
      const now = await rest.getInbox(id);
      if (Number(now.consumedSequence) !== Number(tip.inboxEnd)) { console.log(c.d(`  escape hatch: the chain moved (consumed #${now.consumedSequence}, our tip #${tip.inboxEnd}); re-sync first`)); return; }
      const plan = await planQledgerBatch(rest, { chainId: CHAIN, rollupId: id, submitter: tx.address, ledger: tip.ledger.clone() });
      if (!plan.entries.length) return;
      if (!takeOverPlanMatches(now, await rest.getInbox(id), plan)) {
        console.log(c.d("  escape hatch: the chain moved during planning; re-sync first"));
        return;
      }
      check(await tx.submitBatch(plan.input, { fee: "auto" }),
        `watchtower submits batch ${plan.input.batchIndex}: ${plan.entries.length} posts from its own replay (unanchored: not the creator, see THREAT_MODEL T18)`);
      log({ kind: "escape", index: Number(plan.input.batchIndex), posts: plan.entries.length, submitter: tx.address, reason: d.reason });
      lastReason = "";
    };
    // Polls and WebSocket events share one loop and one signing account.
    let syncing = null, rerun = false;
    const runSync = async () => {
      if (syncing) { rerun = true; return syncing; }
      syncing = (async () => {
        try {
          let tip;
          do {
            rerun = false;
            tip = await rp.sync({ onBatch });
            await challenger?.retry(rp.verdicts);
            try {
              const d = await alerts.delay(tip, stallBlocks ?? 120);
              if (d.alert) console.log(c.y(`  batch delay: ${d.reason}`));
              if (stallBlocks !== undefined) await escape(tip, d);
            } catch (e) { console.log(c.d(`  (delay/takeover error: ${e.message.slice(0, 160)})`)); }
          } while (rerun);
          return tip;
        } catch (e) {
          console.log(c.d(`  (sync error: ${e.message.slice(0, 160)})`));
        } finally { syncing = null; }
      })();
      return syncing;
    };
    // --observe --subscribe: a read-only fast path. It verifies the batch's inbox range against the
    // chain's accumulator and compares both roots without listing every batch; anything unexpected
    // falls back to the canonical replay (runSync), which stays authoritative and prints its own verdict.
    let stream = null;
    const streamCheck = async (ev) => {
      if (!stream) {
        const tip = rp.tip;
        if (!tip) return; // nothing verified yet: the canonical sync seeds us
        const cp = pickCheckpoint({ batches: rp.batches, verdicts: rp.verdicts, tip, final: rp.final, keyOf: batchKey, isRejected });
        stream = createStreamObserver({ rest, chainId: CHAIN, rollupId: id, checkpoint: { ...cp, ledger: tip.ledger.clone(), links: new Map(tip.links) } });
      }
      const t0 = Date.now();
      let searches = 0;
      const since = stream.checkpoint.height ? ` AND tx.height>=${Math.max(1, stream.checkpoint.height - 1)}` : "";
      for (const q of ["rdk_data_posted", "rdk_rollup_deposit"]) {
        searches++;
        for (const t of await rest.searchTxs(`${q}.rollup_id='${id}'${since}`, { pageLimit: 100, maxPages: 5 })) stream.ingest((q === "rdk_data_posted" ? postsFromTx : depositsFromTx)(t, id));
      }
      const r = await stream.onBatchEvent(ev, { priorCalls: searches });
      const note = `${Date.now() - t0} ms, ${r.rpcCalls} RPC calls`;
      if (r.kind === "match") console.log(c.d(`  stream: batch ${ev.batchIndex} state and withdrawals roots match (${note})`));
      else if (r.kind === "mismatch") console.log(c.r(`  stream: batch ${ev.batchIndex} ${[!r.stateOk && "state root", !r.withdrawalsOk && "withdrawals root"].filter(Boolean).join(" and ")} mismatch`) + c.d(` (${note}); canonical replay confirms next`));
      else {
        console.log(c.d(`  stream: batch ${ev.batchIndex} ${r.kind}: ${r.reason}; canonical replay decides`));
        stream = null; // reseed from the canonical sync's verified state on the next event
      }
    };
    // --subscribe: react to batch_submitted events pushed by the node, not to the next poll.
    if (f.subscribe && !f.once) {
      const wsUrl = `${rdk.network.endpoints.rpc.replace(/^http/, "ws")}/websocket`;
      subscribeBatches(wsUrl, id, (ev) => {
        if (challenger) eventAt.set(`${ev.batchIndex}@${ev.height}`, Date.now());
        console.log(c.d(`  event: batch ${ev.batchIndex} submitted in block ${ev.height} (${short(ev.txHash)})`));
        if (observe) streamCheck(ev).catch((e) => console.log(c.d(`  (stream check error: ${String(e?.message ?? e).slice(0, 120)})`)));
        runSync();
      }, { onState: (st) => console.log(c.d(`  events: ${st} (${wsUrl})`)) });
    }
    for (;;) {
      try {
        const tip = await runSync();
        if (observe && f.once && (!tip || tip.standingFraud)) process.exitCode = 1;
        if (tip) await solvency(rp, id, alerts);
      } catch (e) {
        console.log(c.d(`  (poll error: ${e.message.slice(0, 160)})`));
      }
      if (f.once) return;
      await sleep(Number(f.interval ?? 4) * 1000);
    }
  },

  // ---------- one-shot story for the demo video ----------
  async demo() {
    const id = rollupId();
    console.log(c.b(`\n▸ 1. Ana pays Ben for an invoice; the details are sealed to Ana, Ben and the auditor`));
    await cmds.pay("ana", "ben", "0.75", "--ref", "RF73INV20260042", "--memo", "12 wheels Gruyere AOP, net 30, IBAN CH93 0076 2011 6238 5295 7");
    console.log(c.b(`\n▸ 2. Ben leaves the rollup with part of it`));
    await cmds.exit("ben", "0.25", "--ref", "W-0007", "--memo", "payroll top-up");
    console.log(c.b(`\n▸ 3. What the public sees`));
    await cmds.peek();
    console.log(c.b(`\n▸ 4. What the auditor sees`));
    await cmds.audit();
    console.log(c.b(`\n▸ 5. The operator settles a batch on QoreChain`));
    await cmds.batch();
    await cmds.status();
    console.log(c.d(`\nNext: after the challenge window → bergwacht withdraw, bergwacht receipt; to see the watchtower slash a liar → bergwacht cheat while bergwacht watch runs.`));
    void id;
  },
};

const HELP = `
${c.b("Bergwacht")}: a post-quantum payment rollup on QoreChain (testnet).

  setup
    init                         create operator, watcher, auditor, ana, ben (keys in ${DIR})
    balances                     QOR on each account
    fund [QOR]                   operator sends fee money to the others (default 3 QOR)
    keys                         auditor, ana, ben publish ML-KEM-1024 keys on chain
  rollup
    rollups                      every rollup on the testnet
    create [id]                  create the rollup (optimistic, qledger-v1, based) and bond
    deposit <user> <QOR>         credit a user's L2 account
    pay <from> <to> <QOR> --ref R --memo M
                                 L2 transfer + sealed instruction (ref, memo, Travel Rule
                                 IVMS101), one hybrid-signed tx; an RF ref must pass mod 97
    rf <invoice>                 ISO 11649 RF creditor reference for an invoice number
    fastexit <user> <QOR>        withdraw to the LP with a sealed "pay me here"; lp pays at once
    lp                           LP: pay valid fast exits now, ML-DSA-87 receipt, collect later
    exit <user> <QOR> --ref R    L2 withdrawal to the user's qor1 address + sealed instruction
    batch                        re-execute the inbox, submit the next batch (ML-DSA-87 anchor)
    status                       rollup, bond, inbox, batches, L2 balances
    history                      keyless: each batch's submitter, anchored or not, and each rejection's challenger and reward
    withdraw [batch] [i]         pay withdrawal i of a final batch with a Merkle proof
    receipt [batch]              build + verify a settlement receipt (saved to evidence/)
    verify <receipt.json>        verify a receipt against the chain
  confidentiality
    peek                         the inbox as the public sees it
    audit [--iso20022 [file|-]]  the auditor opens and reconciles every sealed instruction;
                                 --iso20022 writes camt.054 XML (evidence/ or stdout with -)
    audit --invoice <RF> <payee> <QOR>  reconcile one invoice against final L2 transfers
  watchtower
    watch [--once]               resume replay, challenge wrong batches, report delay and reserve deficits
    watch --takeover <blocks>    set the delay limit and enable takeover (default alert limit: 120 blocks)
    watch --observe [--subscribe] [--once]  monitor batch roots, delay and solvency without keys
    board [--max-posts N] [--jobs N]  re-execute based rollups on the testnet (default: 3 workers)
    board --coverage [--jobs N] [--minutes M]  replay every batch, no post cap: reproduced / divergent / unchecked + reasons (evidence/net-coverage.json)
    board --only <id|sha256(id)> --batch N  reproduce one batch's result keyless
    board --compare <file>       same run, read-only: diff the live board against a saved snapshot
    cheat                        the operator publishes a batch with a wrong state root
    disclose <seq> [--as role]   ticket opening ONE payment for a regulator (evidence/ticket-*.json)
    check-ticket <file>          anyone checks a ticket against QoreChain
    rotate [auditor]             crypto-agility drill: rotate the ML-KEM-1024 key on chain
  evm (BergwachtSettlement)
    evm-setup [QOR]              fund the unified EVM account, register its ML-DSA-87 key
    deploy                       deploy the contract through a hybrid-opened EVM window
    check-settlement <rollup> <batch>  read-only: contract accepts the real anchor, refuses a forged root
    settle [batch]               attest a batch anchor on the EVM (pqcVerify + pqcKeyStatus)
    prove <user> [atLeast]       prove an L2 balance against the attested root (SHA-256 witness)
  q-day
    qday                         Mallory holds Ana's classical key: every attempt is refused
  shared rollup
    use <rollup-id>              run on an existing based qledger rollup (fees only)
    link                         link each user's wallet to its L2 account (ML-DSA-44)
  evidence                       write evidence/ONCHAIN.md from the event log
  demo                           pay → exit → peek → audit → batch → status
`;

const [cmd, ...args] = process.argv.slice(2);
if (!cmd || !cmds[cmd]) { console.log(HELP); process.exit(cmd && cmd !== "help" ? 1 : 0); }
try {
  await cmds[cmd](...args);
  process.exit(process.exitCode ?? 0);
} catch (e) {
  console.error(c.r(`error: ${e.message}`));
  process.exit(1);
}
