import { buildSettlementReceipt, bytesToHex, decodeWireBytes, verifySettlementReceipt } from "@qorechain/rdk";
import { batchHistory } from "./chain-history.mjs";
import { isFinal, isRejected } from "./lifecycle.mjs";
import { isTransportError } from "./check-status.mjs";

// Pure helpers for scripts/judge.mjs: what kind of evidence each check rests on, and how it is reported.
// A "file" check reads local .md/.json only; it can say "file present", never PASS.
// Rows 4 and 6 read the chain since #207.

export const CHECK_KINDS = { 1: "chain", 2: "chain", 3: "chain", 4: "chain", 5: "chain", 6: "chain", 7: "chain" };

export function label(r) {
  if (!r.pass) return "FAIL";
  if (r.skipped) return "skipped (offline)";
  return r.kind === "file" ? "file present" : "PASS";
}

export function summarize(results) {
  const part = (kind, okWord) => {
    const rs = results.filter((r) => r.kind === kind);
    const ok = rs.filter((r) => r.pass && !r.skipped).length;
    const skipped = rs.filter((r) => r.pass && r.skipped).length;
    const fail = rs.filter((r) => !r.pass).length;
    return `${kind}: ${ok} ${okWord}${kind === "chain" ? `, ${skipped} skipped (offline)` : ""}, ${fail} FAIL`;
  };
  const skipped = results.some((r) => r.pass && r.skipped);
  return `${part("chain", "PASS")} | ${part("file", "present")}${skipped ? ` | NOT VERIFIED: chain checks skipped offline (exit ${exitCode(results)})` : ""}`;
}

// A chain check that failed while the transport was failing was not decided: skipped, not FAIL.
export function transportSkip(r, transportFailed) {
  if (r.pass || r.kind !== "chain" || !transportFailed) return r;
  return { ...r, pass: true, skipped: true, detail: "chain unreachable; not checked" };
}

// 1 = a check failed; 3 = nothing failed but a chain check was skipped offline; 0 = clean.
export function exitCode(results) {
  if (results.some((r) => !r.pass)) return 1;
  return results.some((r) => r.skipped) ? 3 : 0;
}

export async function checkFinalAnchors(rollupId, { rest, network }) {
  try {
    const finals = (await rest.listBatches(rollupId)).filter((batch) => isFinal(batch.status));
    if (!finals.length) throw new Error("no final batches yet");
    const rollup = await rest.getRollup(rollupId);
    if (!rollup.layerId) throw new Error(`rollup ${rollupId} has no multilayer layer`);
    const anchors = await rest.getAnchors(rollup.layerId);
    const byIndex = new Map(anchors.map((anchor) => [anchor.layerHeight, anchor]));
    let verified = 0;
    let creatorAccount;
    for (const batch of finals) {
      const anchor = byIndex.get(batch.batchIndex);
      if (!anchor) continue;
      if (!anchor.stateRoot || anchor.stateRoot !== bytesToHex(decodeWireBytes(batch.stateRoot))) {
        throw new Error(`batch ${batch.batchIndex}: anchor root does not match the final state root`);
      }
      // The SDK builder finds anchors by root. Scope it to the matched index so equal roots
      // across consecutive batches never select a different batch's anchor.
      creatorAccount ??= await rest.getPqcAccount(rollup.creator);
      const client = { network, rest: {
        getRollup: async () => rollup,
        getBatch: async () => batch,
        getAnchors: async () => [anchor],
        getPqcAccount: async () => creatorAccount,
      } };
      const receipt = await buildSettlementReceipt(client, rollupId, batch.batchIndex);
      const result = await verifySettlementReceipt(receipt, { client });
      if (!result.valid) throw new Error(`batch ${batch.batchIndex}: ${result.reason}`);
      verified++;
    }
    if (!verified) throw new Error("no verified creator anchors for final batches");
    return `${verified} verified anchor signature(s); ${finals.length - verified} final batch(es) without a creator anchor`;
  } catch (error) {
    if (!isTransportError(error) && error?.status !== 429 && !(error?.status >= 500)) throw error;
    return { skipped: true, detail: "NOT CHECKED: could not read batch, anchor or creator key from the chain" };
  }
}

// The tx hash on the ONCHAIN.md row "… withdraws #<index> …(…/tx/<HASH>)".
export function findWithdrawalTx(md, index = 0) {
  const re = new RegExp(`withdraws #${index}\\b[^\\n]*?/tx/([0-9A-Fa-f]{64})`);
  return md.match(re)?.[1] ?? null;
}

// Read-only REST: the tx must exist and have succeeded. A network error means offline, not failure.
export async function readWithdrawalTx(hash, { fetch: f = fetch, base, rollupId, index = 0 }) {
  let res;
  try { res = await f(`${base}/cosmos/tx/v1beta1/txs/${hash}`); } catch { return { skipped: true }; }
  if (!res.ok) throw new Error(`withdrawal tx ${hash.slice(0, 10)}… not on chain (HTTP ${res.status})`);
  const body = await res.json();
  const t = body.tx_response;
  if (!t) throw new Error("no tx_response");
  if (Number(t.code) !== 0) throw new Error(`withdrawal tx failed on chain (code ${t.code})`);
  const msgs = (body.tx?.body?.messages ?? []).filter((m) => m["@type"] === "/qorechain.rdk.v1.MsgExecuteWithdrawal");
  if (!msgs.length) throw new Error("tx has no /qorechain.rdk.v1.MsgExecuteWithdrawal message");
  const own = msgs.filter((m) => m.rollup_id === rollupId);
  if (!own.length) throw new Error(`MsgExecuteWithdrawal is for another rollup than ${rollupId}`);
  if (!own.some((m) => String(m.withdrawal_index) === String(index))) throw new Error(`no MsgExecuteWithdrawal with withdrawal_index ${index}`);
  return { height: Number(t.height), hash: t.txhash };
}

/**
 * Row 4: every `rdk_fraud_upheld` of the rollup, with the rejected root the chain saw (from the
 * batch_submitted tx) set against the honest root our replay computes for that batch's inbox range.
 * `honestRoot(inboxEnd)` -> hex. Throws unless there is at least one rejection and all of them differ.
 */
export async function checkRejections({ rest, rollupId, honestRoot }) {
  const { submissions, rejections } = await batchHistory(rest, rollupId);
  if (!rejections.length) throw new Error(`no rdk_fraud_upheld event for ${rollupId} on chain`);
  // The listing holds one record per index (the chain reuses indices): a resubmission is accepted only if it is that record and final.
  const listed = await rest.listBatches(rollupId);
  const accepted = (x) => listed.some((b) => Number(b.batchIndex) === x.index && Number(b.submittedAt) === x.submittedAt && isFinal(b.status) && !isRejected(b.status));
  const out = [];
  for (const r of rejections) {
    if (!r.stateRoot || r.inboxEnd === null) throw new Error(`rejected submission of batch ${r.index} not found on chain (root or inbox range unknown)`);
    const honest = String(await honestRoot(r.inboxEnd)).toLowerCase();
    if (honest === r.stateRoot.toLowerCase()) throw new Error(`batch ${r.index}: the rejected root equals our replay's honest root`);
    // The chain's own honest root for this batch: the accepted resubmission of the same index over the same inbox range.
    const resub = submissions.find((x) => x.index === r.index && x.submittedAt > r.height && x.inboxEnd === r.inboxEnd && x.stateRoot && accepted(x));
    if (!resub) throw new Error(`batch ${r.index}: no final, unrejected resubmission over the same inbox range (end ${r.inboxEnd}) after the rejection`);
    if (honest !== resub.stateRoot.toLowerCase()) throw new Error(`batch ${r.index}: our replay's root ${honest.slice(0, 12)}… does not equal the accepted resubmission's root ${resub.stateRoot.slice(0, 12)}…`);
    out.push({ index: r.index, challengeTx: r.hash, challenger: r.challenger, chainRoot: r.stateRoot, honestRoot: honest, resubmissionTx: resub.hash });
  }
  return out;
}

const ROLE_NAMES = ["operator", "watcher", "auditor", "ana", "ben"];

/** ONCHAIN.md: the accounts table (role -> first qor1 address) and every transaction row that starts with a role name and has a tx hash. */
export function parseOnchain(md) {
  const accounts = {};
  const rows = [];
  for (const line of md.split("\n")) {
    const a = line.match(/^\|\s*([\w ()/,.-]+?)\s*\|\s*`(qor1[0-9a-z]+)`/);
    if (a && !(a[1] in accounts)) accounts[a[1]] = a[2];
    const t = line.match(/^\|[^|]*\|\s*([^|]*?)\s*\|\s*\[[^\]]*\]\([^)]*\/tx\/([0-9A-Fa-f]{64})[?#)]/);
    const role = t && ROLE_NAMES.find((r) => new RegExp(`^${r}\\b`).test(t[1]));
    if (role) rows.push({ role, hash: t[2], text: t[1] });
  }
  return { accounts, rows };
}

/** At least `n` rows, deterministic: the first row of each role, then evenly spaced rows until `n` (or all rows). */
export function pickRows(rows, n = 8) {
  const picked = new Set();
  for (const role of ROLE_NAMES) { const i = rows.findIndex((r) => r.role === role); if (i >= 0) picked.add(i); }
  const step = Math.max(1, Math.floor(rows.length / n));
  for (let i = 0; i < rows.length && picked.size < Math.min(n, rows.length); i += step) picked.add(i);
  for (let i = 0; i < rows.length && picked.size < Math.min(n, rows.length); i++) picked.add(i);
  return [...picked].sort((a, b) => a - b).map((i) => rows[i]);
}

// The message field that names the signer; owner, withdrawer, challenger, sequencer ... can name other parties.
const SIGNER_FIELDS = ["sender", "poster", "from_address", "creator"];

/** Row 6: fetch each row's tx: code 0 and a message whose signer field is the account of the role the row names. */
export async function checkTxRows({ rows, accounts, fetch: f = fetch, base, min = 5 }) {
  if (rows.length < min) throw new Error(`ONCHAIN.md has ${rows.length} usable tx rows, need at least ${min}`);
  for (const row of rows) {
    const addr = accounts[row.role];
    if (!addr) throw new Error(`no address for role ${row.role} in the ONCHAIN.md accounts table`);
    let res;
    try { res = await f(`${base}/cosmos/tx/v1beta1/txs/${row.hash}`); } catch { return { skipped: true }; }
    if (!res.ok) throw new Error(`tx ${row.hash.slice(0, 10)}… (${row.role}) not on chain (HTTP ${res.status})`);
    const body = await res.json();
    const t = body.tx_response;
    if (!t) throw new Error(`tx ${row.hash.slice(0, 10)}…: no tx_response`);
    if (Number(t.code) !== 0) throw new Error(`tx ${row.hash.slice(0, 10)}… failed on chain (code ${t.code})`);
    const msgs = body.tx?.body?.messages ?? [];
    if (!msgs.some((m) => SIGNER_FIELDS.some((k) => m[k] === addr))) throw new Error(`tx ${row.hash.slice(0, 10)}… is not signed by ${row.role} (${addr})`);
  }
  return { checked: rows.length };
}

const PQC_EXT = "/qorechain.pqc.v1.PQCHybridSignature";
const flatMsgs = (msgs) => msgs.flatMap((m) => (m["@type"] === "/cosmos.authz.v1beta1.MsgExec" ? flatMsgs(m.msgs ?? []) : [m]));
const evAttr = (ev, key) => ev.attributes?.find((a) => a.key === key)?.value;
// ML-DSA-87 signatures are 4627 bytes; the extension must carry one.
const MLDSA87_SIG_BYTES = 4627;

/**
 * Row 7 (#272): every tx that submitted a batch to `rollupId` (found by its `batch_submitted` event, read from the
 * chain) carries a PQCHybridSignature extension with an ML-DSA-87 sized signature. `roles` maps address -> role name
 * for the count. Any unsigned submission throws (FAIL); an unreadable tx or a transport error is NOT CHECKED.
 */
export async function checkHybridSigned({ rest, rollupId, roles = {} }) {
  let txs;
  try { txs = await rest.searchTxs(`batch_submitted.rollup_id='${rollupId}'`); } catch (error) {
    if (!isTransportError(error) && error?.status !== 429 && !(error?.status >= 500)) throw error;
    return { skipped: true, detail: "NOT CHECKED: could not read the batch submissions from the chain" };
  }
  const seen = new Set();
  const unsigned = [];
  const counts = {};
  let unreadable = 0;
  for (const tx of txs) {
    if (!(tx.events ?? []).some((e) => e.type === "batch_submitted" && evAttr(e, "rollup_id") === rollupId)) continue;
    if (seen.has(tx.txhash)) continue;
    seen.add(tx.txhash);
    const body = tx.tx?.body;
    if (!body || !Array.isArray(body.messages)) { unreadable++; continue; }
    const hybrid = (body.extension_options ?? []).some((x) => x?.["@type"] === PQC_EXT
      && Buffer.from(String(x.pqc_signature ?? ""), "base64").length === MLDSA87_SIG_BYTES);
    if (!hybrid) { unsigned.push(tx.txhash); continue; }
    const submit = flatMsgs(body.messages).find((m) => m["@type"] === "/qorechain.rdk.v1.MsgSubmitBatch" && m.rollup_id === rollupId);
    const who = submit?.sequencer;
    const role = roles[who] ?? (who ? `${who.slice(0, 10)}…` : "unknown");
    counts[role] = (counts[role] ?? 0) + 1;
  }
  if (!seen.size) throw new Error(`no batch submission of ${rollupId} found on chain`);
  if (unsigned.length) throw new Error(`${seen.size - unsigned.length} of ${seen.size} batch submissions hybrid-signed; no PQCHybridSignature (ML-DSA-87) in tx ${unsigned.map((h) => h.slice(0, 10)).join(", ")}…`);
  if (unreadable) return { skipped: true, detail: `NOT CHECKED: ${unreadable} of ${seen.size} batch submission tx(s) unreadable` };
  const by = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", ");
  return `${seen.size} of ${seen.size} batch submissions hybrid-signed (${by})`;
}
