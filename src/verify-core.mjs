// Verify a settlement receipt or a disclosure ticket against QoreChain, from a browser (#150).
//
// This module is what web/verify.html runs: scripts/build-web.mjs bundles it into
// web/verify/verify.js (committed, so the static host needs no build step), and
// test/web-verify.test.mjs imports that same bundle under node:test. The checks are not
// re-implemented here: a receipt goes through the RDK's verifySettlementReceipt (what
// `bergwacht verify` calls) and a ticket through src/disclose.mjs checkTicket (what
// `bergwacht check-ticket` calls), with the two inbox posts read by src/inbox-read.mjs and
// checked against the chain's inbox accumulator exactly like the CLI's index does.
//
// Every chain read is a GET to the public QoreChain REST endpoint, made by the browser itself.
// If the endpoint refuses the browser (CORS or network error) and the page runs in "auto" mode,
// the read is retried through the dashboard's same-origin read-only proxy (`/rpc/rest/...`); the
// reads log says which route each read took.

import { RestClient, verifySettlementReceipt, getNetwork } from "@qorechain/rdk";
import { anchorFinality } from "./settle.mjs";
import { checkTicket } from "./disclose.mjs";
import { checkDataReceiptOffline } from "./data-receipt.mjs";
import { postsFromTx, depositsFromTx, checkedRange } from "./inbox-read.mjs";
import { verifyProofBundle, checkBundleOnChain, PROOF_CHECKS, CHAIN_CHECKS, BUNDLE_TYPE } from "./proof-bundle.mjs";

export { PROOF_CHECKS, CHAIN_CHECKS };

export const DEFAULT_REST = getNetwork("testnet").endpoints.rest;
export const DEFAULT_PROXY_REST = "/rpc/rest";

const trimSlash = (u) => String(u ?? "").trim().replace(/\/+$/, "");

/**
 * #181: sentences for anything that makes the page read from somewhere other than the defaults
 * (it can come from a link: ?rest=, ?proxy=, ?mode=). A node that is not ours can answer VALID
 * to anything. Empty array = defaults.
 */
export function endpointWarnings({ rest = DEFAULT_REST, proxyRest = DEFAULT_PROXY_REST, mode = "auto" } = {}) {
  const out = [];
  if (trimSlash(rest) !== trimSlash(DEFAULT_REST)) {
    out.push(`This page reads the chain from ${trimSlash(rest) || "(nothing)"}, not from the default QoreChain testnet node (${DEFAULT_REST}). A node you do not trust can answer VALID for anything; use it only if you run or trust that node.`);
  }
  if (trimSlash(proxyRest) !== trimSlash(DEFAULT_PROXY_REST)) {
    out.push(`The proxy is set to ${trimSlash(proxyRest) || "(nothing)"}, not the default ${DEFAULT_PROXY_REST}. Whoever runs that proxy sees and can change every read.`);
  }
  if (mode === "proxy") {
    out.push("Route is proxy only: every read goes through the proxy, so you trust its host to forward them unchanged.");
  }
  return out;
}

/** Receipt checks in the order verifySettlementReceipt runs them; it stops at the first failure. */
export const RECEIPT_CHECKS = [
  ["rollupLayerBinding", "the rollup is anchored to the layer the receipt names"],
  ["batchStateRoot", "the chain's batch carries this state root"],
  ["anchorOnChain", "a multilayer anchor on chain carries this root, height and signature"],
  ["creatorAuthority", "the rollup's creator has an ML-DSA-87 key registered on chain"],
  ["chainBinding", "the receipt is for this chain (qorechain-diana)"],
  ["pqcSignature", "the ML-DSA-87 anchor signature verifies under the creator's key"],
  ["anchorFinal", "the anchor's root equals the chain's finalized batch (a signed anchor alone is not final, #265)"],
];

/** Ticket checks in checkTicket's order; it stops after a failed decryption. */
export const TICKET_CHECKS = [
  ["postOnChainMatches", "the post on chain is the one the ticket names (SHA-256)"],
  ["keyMatchesCommitment", "the content key matches the envelope's on-chain key commitment"],
  ["decrypts", "the key decrypts the sealed instruction (AES-256-GCM)"],
  ["boundToNextTx", "the instruction points at the L2 payment posted right after it"],
  ["sameWallet", "both posts come from the same wallet"],
  ["amountAndPayee", "decrypted amount and payee equal the L2 payment"],
];

/** Data-receipt checks (#215): inclusion of a sealed post and its L2 payment in one batch. */
export const INCLUSION_CHECKS = [
  ["type", "the file is a Bergwacht data receipt"],
  ["sameBatch", "the sealed post and the L2 payment after it are both inside the batch's inbox range"],
  ["postHash", "the sealed post's bytes are the ones the receipt names (SHA-256)"],
  ["parses", "the post is a sealed instruction (ciphertext only)"],
  ["l2TxMatchesPost", "the instruction names the L2 payment the receipt names"],
  ["boundNextIsL2", "the entry after the sealed post is an L2 payment"],
  ["nextHashMatches", "that L2 payment is the one the instruction names"],
  ["sameL1TxField", "the receipt's same-L1-transaction flag agrees with its L1 hashes"],
  ["batchFinal", "the batch is final (its challenge window has closed)"],
];
export const EXECUTED_LABEL = "the L2 payment executed: inclusion does not show it; only a replay of the batch (a watchtower) can";

/**
 * Offline view of a data receipt next to the two posts it names. Inclusion only: the last row,
 * execution, is always "not-checked". Reads nothing and decrypts nothing.
 */
export function inclusionView(receipt, sealedPayload, nextPayload) {
  const r = checkDataReceiptOffline(receipt, sealedPayload, nextPayload);
  const rows = INCLUSION_CHECKS.map(([key, label]) => ({ key, label, status: r.checks[key] ? "valid" : "not-valid" }));
  rows.push({ key: "executed", label: EXECUTED_LABEL, status: "not-checked" });
  return { kind: "inclusion", included: r.included, final: r.checks.batchFinal, valid: r.valid, executed: "not-checked", checks: r.checks, rows };
}

/** "receipt", "ticket", "bundle" (a batch proof bundle, #216) or undefined. */
export function kindOf(json) {
  if (!json || typeof json !== "object") return undefined;
  if (json.type === "bergwacht-disclosure-ticket") return "ticket";
  if (json.type === BUNDLE_TYPE) return "bundle";
  if (typeof json.stateRoot === "string" && typeof json.pqcSignature === "string" && json.rollupId) return "receipt";
  return undefined;
}

/** The field a one-bit change goes into: the receipt's state root, the ticket's content key. */
const FLIP_FIELD = { receipt: "stateRoot", ticket: "contentKey" };

/** The same file with the lowest bit of the field's last hex digit flipped. */
export function flipOneDigit(json) {
  if (kindOf(json) === "bundle") return flipBundleHash(json);
  const field = FLIP_FIELD[kindOf(json)];
  if (!field) throw new Error("neither a settlement receipt nor a disclosure ticket");
  const h = String(json[field]);
  const i = h.length - 1;
  const after = (parseInt(h[i], 16) ^ 1).toString(16);
  return { file: { ...json, [field]: h.slice(0, i) + after }, field, index: i, before: h[i], after };
}

/** A bundle with one bit of its first part's manifest hash flipped; the field is named after the part. */
function flipBundleHash(json) {
  const file = JSON.parse(JSON.stringify(json));
  const m = file.manifest?.[0];
  if (!m || typeof m.sha256 !== "string") throw new Error("this proof bundle has no manifest to flip");
  const h = m.sha256;
  const i = h.length - 1;
  const after = (parseInt(h[i], 16) ^ 1).toString(16);
  m.sha256 = h.slice(0, i) + after;
  return { file, field: `${m.path} sha256`, index: i, before: h[i], after };
}

/**
 * A fetch for RestClient that logs every read and routes it.
 * mode "direct": only the public endpoint. "proxy": only the same-origin proxy.
 * "auto": the public endpoint; after the first network/CORS failure, the proxy for the rest.
 */
export function routedFetch({ rest = DEFAULT_REST, proxyRest = DEFAULT_PROXY_REST, mode = "auto", fetch: f, reads }) {
  const base = rest.replace(/\/+$/, "");
  const proxy = String(proxyRest ?? "").replace(/\/+$/, "");
  const doFetch = f ?? ((u, i) => globalThis.fetch(u, i));
  let viaProxy = mode === "proxy";
  const one = async (route, url, p, init) => {
    const t0 = Date.now();
    try {
      const res = await doFetch(url, init);
      reads.push({ path: p, route, url, status: res.status, ms: Date.now() - t0 });
      return res;
    } catch (err) {
      reads.push({ path: p, route, url, status: 0, ms: Date.now() - t0, error: String(err?.message ?? err) });
      throw err;
    }
  };
  return async (url, init) => {
    const u = String(url);
    const p = u.startsWith(base) ? u.slice(base.length) : u;
    if (viaProxy) return one("proxy", proxy + p, p, init);
    try {
      return await one("direct", base + p, p, init);
    } catch (err) {
      if (mode !== "auto" || !proxy) throw err;
      viaProxy = true;
      return one("proxy", proxy + p, p, init);
    }
  };
}

function chainClient(opts) {
  const reads = [];
  const network = getNetwork("testnet");
  const rest = new RestClient(opts.rest ?? DEFAULT_REST, { fetch: routedFetch({ ...opts, reads }) });
  return { client: { rest, network }, reads };
}

/** valid / not-valid / not-checked per check: after the first failure in run order nothing else ran. */
function rowsFor(table, checks, stopAfterFail) {
  let stopped = false;
  return table.map(([key, label]) => {
    const status = stopped ? "not-checked" : checks[key] ? "valid" : "not-valid";
    if (!checks[key] && stopAfterFail(key)) stopped = true;
    return { key, label, status };
  });
}

export async function verifyReceipt(receipt, opts = {}) {
  const { client, reads } = chainClient(opts);
  const v = await verifySettlementReceipt(receipt, { client });
  // #265: final only when the signed root equals the canonical finalized Diana batch's. A different
  // root at that index and an unreadable chain are different results, never "final".
  const finality = v.valid ? await anchorFinality(receipt, client.rest) : { state: "unavailable", error: "the receipt itself failed, nothing to compare" };
  const rows = rowsFor(RECEIPT_CHECKS, v.checks, () => !v.valid).map((r) => r.key !== "anchorFinal" || !v.valid ? r : {
    ...r, status: finality.state === "final" ? "valid" : finality.state === "unavailable" ? "not-checked" : "not-valid",
  });
  const finalReason = finality.state === "root-mismatch" ? `the chain's batch ${receipt.batchIndex} carries root ${finality.chainRoot}, not this anchor's: a signed anchor is not the canonical one`
    : finality.state === "not-final" ? `batch ${receipt.batchIndex} is not final (status ${finality.status})`
    : finality.state === "unavailable" ? `finality NOT CHECKED: ${finality.error}` : undefined;
  const valid = v.valid && finality.state !== "root-mismatch";
  // The headline never reads as plain VALID unless the anchor is also final (reviewer #265).
  const headline = !valid ? "NOT VALID" : finality.state === "final" ? "VALID" : finality.state === "not-final" ? "VALID · not final yet" : "VALID · finality not checked";
  return {
    kind: "receipt", valid, headline, checks: v.checks,
    reason: v.reason ?? finalReason, finality, reads, rows,
    title: `${receipt.rollupId} batch ${receipt.batchIndex}`,
    anchor: v.anchor ? { mainChainHeight: v.anchor.mainChainHeight, layerHeight: v.anchor.layerHeight } : undefined,
  };
}

const ROLLUP_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/**
 * Inbox entries from+1..to, accumulator-checked. First a by-sequence event query (two posts);
 * only if the node's index does not answer that, every post of the rollup (minutes on a busy one).
 */
async function entriesFor(rest, { chainId, rollupId, from, to, onProgress }) {
  const bySeq = new Map();
  const collect = async (query) => {
    for (const tx of await rest.searchTxs(query, { pageLimit: 100, maxPages: 500 })) {
      for (const e of [...postsFromTx(tx, rollupId), ...depositsFromTx(tx, rollupId)]) bySeq.set(e.seq, e);
    }
  };
  const range = (ev) => `${ev}.rollup_id='${rollupId}' AND ${ev}.sequence>=${from + 1} AND ${ev}.sequence<=${to}`;
  await collect(range("rdk_data_posted"));
  await collect(range("rdk_rollup_deposit"));
  let scan = "targeted";
  const missing = () => { for (let s = from + 1; s <= to; s++) if (!bySeq.has(s)) return true; return false; };
  if (missing()) {
    scan = "full";
    onProgress?.(`the node did not answer the by-sequence query; reading every post of ${rollupId} (minutes on a busy rollup such as setoff-1)`);
    await collect(`rdk_data_posted.rollup_id='${rollupId}'`);
    await collect(`rdk_rollup_deposit.rollup_id='${rollupId}'`);
  }
  return { entries: await checkedRange({ rest, chainId, rollupId, from, to, bySeq }), scan };
}

export async function verifyTicket(ticket, opts = {}) {
  const { client, reads } = chainClient(opts);
  const blank = Object.fromEntries(TICKET_CHECKS.map(([k]) => [k, false]));
  const title = `${ticket.rollupId} post #${ticket.seq}`;
  const refuse = (error, scan) => ({
    kind: "ticket", valid: false, checks: blank, error, reads, scan, title,
    rows: TICKET_CHECKS.map(([key, label]) => ({ key, label, status: "not-checked" })),
  });
  if (!ROLLUP_ID.test(String(ticket.rollupId ?? ""))) return refuse("the ticket's rollup id is not a valid rollup id");
  const seq = Number(ticket.seq);
  if (!Number.isSafeInteger(seq) || seq < 1) return refuse("the ticket's inbox sequence is not a positive integer");
  let got;
  try {
    got = await entriesFor(client.rest, { chainId: client.network.chainId, rollupId: ticket.rollupId, from: seq - 1, to: seq + 1, onProgress: opts.onProgress });
  } catch (err) {
    return refuse(`could not read posts #${seq}..#${seq + 1} from the chain: ${err.message}`);
  }
  const [sealedEntry, nextEntry] = got.entries;
  const r = checkTicket(ticket, sealedEntry, nextEntry);
  return {
    kind: "ticket", valid: r.valid, checks: r.checks, error: r.error, reads, scan: got.scan, title,
    // checkTicket returns early when the post is no sealed instruction, or does not decrypt
    rows: rowsFor(TICKET_CHECKS, r.checks, (k) => k === "decrypts" || (k === "postOnChainMatches" && r.error === "not a sealed instruction")),
    body: r.body, recipients: r.recipients,
  };
}

/**
 * #216: a proof bundle. First offline (src/proof-bundle.mjs): part hashes, root chain, inbox-range
 * hash, re-execution, anchor signature. The anchor signs only the new state root, so then two
 * read-only chain reads: the chain's batch record must equal the claim and be final, and the
 * creator's registered key must equal the bundled one. `verdict`: "valid" only when both chain
 * checks passed; "offline-only" when the offline checks passed but the chain could not be read
 * (shown as "offline checks passed, chain NOT CHECKED", never VALID); otherwise "not-valid".
 */
export async function verifyBundle(bundle, opts = {}) {
  const v = verifyProofBundle(bundle);
  const title = `${bundle?.rollupId} batch ${bundle?.batchIndex}`;
  const rowsOf = (checks) => [...PROOF_CHECKS, ...CHAIN_CHECKS].map(([key, label]) => ({
    key, label, status: checks[key] === true ? "valid" : checks[key] === false ? "not-valid" : "not-checked",
  }));
  if (!v.valid) {
    return { kind: "bundle", valid: false, verdict: "not-valid", checks: v.checks, reason: v.reason, reads: [], reexec: v.reexec, rows: rowsOf(v.checks), title };
  }
  const { client, reads } = chainClient(opts);
  const c = await checkBundleOnChain(bundle, client.rest, { chainId: client.network.chainId });
  const checks = { ...v.checks, ...c.checks };
  if (c.pruned) {
    return { kind: "bundle", valid: false, verdict: "offline-only", checks, reads, reexec: v.reexec, rows: rowsOf(checks), title, reason: c.reason };
  }
  if (c.unreachable) {
    return {
      kind: "bundle", valid: false, verdict: "offline-only", checks, reads, reexec: v.reexec, rows: rowsOf(checks), title,
      reason: `offline checks passed, chain NOT CHECKED: ${c.error}. The anchor signs only the new state root; the rest of the claim and the key are bound only by the chain's records.`,
    };
  }
  const valid = c.checks.chainClaim === true && c.checks.chainKey === true;
  return { kind: "bundle", valid, verdict: valid ? "valid" : "not-valid", checks, reason: c.reason, reads, reexec: v.reexec, rows: rowsOf(checks), title };
}

/** Verify any of our evidence files. Throws only when the file is none of the kinds. */
export async function verifyFile(json, opts = {}) {
  const kind = kindOf(json);
  if (kind === "bundle") return verifyBundle(json, opts);
  if (kind === "receipt") return verifyReceipt(json, opts);
  if (kind === "ticket") return verifyTicket(json, opts);
  throw new Error("this file is neither a settlement receipt nor a disclosure ticket nor a proof bundle");
}
