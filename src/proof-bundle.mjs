// A portable proof bundle for one Bergwacht batch (#216).
//
// One JSON file that anyone can check offline, in Node or in the browser (web/verify.html runs
// this module through src/verify-core.mjs). It carries four parts, each as its exact bytes:
//
//   batch.json      the batch claim: inbox range, prevStateRoot, stateRoot, withdrawalsRoot, dataHash
//   pre-state.json  every qledger account before the batch (id, balance, nonce)
//   inputs.json     the inbox posts the batch consumed, and the inbox accumulator before them
//   anchor.json     the settlement receipt of the multilayer anchor (ML-DSA-87 signature over the
//                   new state root) and the creator's ML-DSA-87 public key
//
// and a manifest with the SHA-256 and size of each part. Verify runs, in this order, stopping at
// the first failure:
//
//   format          the file is a bundle of this version with exactly these four parts
//   partHashes      every part hashes to its manifest entry
//   rootChain       the pre-state hashes to prevStateRoot; header, claim and anchor name the same
//                   chain, rollup, batch, roots and anchor
//   inputsCommit    the posts are inboxStart+1..inboxEnd and hash to the batch's dataHash
//   reexec          re-executing the posts on the pre-state (replayDetailed, the watchtower's code)
//                   gives exactly the claimed stateRoot and withdrawalsRoot
//   anchorSignature the anchor's ML-DSA-87 signature over that stateRoot verifies under the key
//
// What it cannot prove offline: the anchor signs only the new state root. prevStateRoot, the inbox
// range, dataHash and withdrawalsRoot are bound only by comparing the claim with the chain's
// record of the batch, and the bundled key only by comparing it with the key the chain registered
// for the rollup's creator. Without those two reads a self-consistent bundle can rewrite a batch's
// history around the genuine anchor (e.g. zero posts, prevStateRoot = stateRoot, no withdrawals).
// checkBundleOnChain does the two reads (CHAIN_CHECKS); src/verify-core.mjs runs it after the
// offline checks and never shows a plain VALID without it. A pruned batch record (404, but the
// anchor at that height still carries the state root) leaves the claim NOT CHECKED. Offline,
// batch 0 must start from genesis (empty-ledger prevStateRoot, inbox start 0).
// This is re-execution, not a succinct proof: the verifier redoes the batch's work.

import {
  QledgerLedger, qledgerAccumulate, inboxRangeHash, withdrawalsRootMatches, anchorSignBytes,
  pqcVerify, bytesToHex, hexToBytes, isRestNotFound,
} from "@qorechain/rdk";
import { replayDetailed } from "./replay.mjs";
import { sha256 } from "./sealed.mjs";

export const BUNDLE_TYPE = "bergwacht-proof-bundle";
export const BUNDLE_VERSION = 1;
export const PART_NAMES = ["batch.json", "pre-state.json", "inputs.json", "anchor.json"];

/** Checks in run order, with the sentence the browser page shows. */
export const PROOF_CHECKS = [
  ["format", "the file is a proof bundle (v1) with exactly its four parts"],
  ["partHashes", "every part's SHA-256 and size equal the manifest"],
  ["rootChain", "pre-state → prevStateRoot; header, batch claim and anchor name the same roots, batch and anchor"],
  ["inputsCommit", "the inbox posts are the batch's range and hash to its dataHash"],
  ["reexec", "re-executing the posts on the pre-state gives the claimed state root and withdrawals root"],
  ["anchorSignature", "the anchor's ML-DSA-87 signature over the new state root verifies under the bundled key"],
];

/** Chain reads after the offline checks (read-only GETs). */
export const CHAIN_CHECKS = [
  ["chainClaim", "QoreChain's record of this batch equals the claim (prevStateRoot, stateRoot, withdrawalsRoot, dataHash, inbox range) and is final"],
  ["chainKey", "the bundled anchor key is the ML-DSA-87 key QoreChain registered for the rollup's creator"],
];

const enc = new TextEncoder();
const EMPTY_ROOT = bytesToHex(new QledgerLedger().root());
const hashHex = (s) => bytesToHex(sha256(enc.encode(s)));
const HEX64 = /^[0-9a-f]{64}$/;
const lowerHex = (h) => (h instanceof Uint8Array ? bytesToHex(h) : String(h ?? "")).replace(/^0x/i, "").toLowerCase();
const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

function ledgerOf(accounts) {
  const l = new QledgerLedger();
  for (const a of accounts) l.set(hexToBytes(a.id), BigInt(a.balance), BigInt(a.nonce));
  return l;
}

const entriesOf = (inputs) => inputs.entries.map((e) => ({
  seq: Number(e.seq), height: BigInt(e.height), poster: String(e.poster), payload: hexToBytes(e.payload),
}));

/** The ML-DSA-87 signature of a settlement receipt under `publicKeyHex`: "v2", "v1", or undefined. */
export function anchorSignatureVersion(receipt, publicKeyHex) {
  const fields = {
    chainId: receipt.chainId, layerId: receipt.layerId, layerHeight: receipt.layerHeight,
    stateRoot: receipt.stateRoot, validatorSetHash: receipt.validatorSetHash ?? "",
    transactionCount: receipt.transactionCount ?? 0, compressedStateProof: receipt.compressedStateProof ?? "",
  };
  const ok = (version) => {
    try {
      return pqcVerify(hexToBytes(publicKeyHex), anchorSignBytes(fields, version), hexToBytes(receipt.pqcSignature)) === true;
    } catch {
      return false;
    }
  };
  if (receipt.chainId && ok("v2")) return "v2";
  if (ok("v1")) return "v1";
  return undefined;
}

/**
 * Build a bundle. Throws when the inputs do not re-execute to the claimed roots, or when the
 * result would not verify: a bundle this function returns always passes verifyProofBundle.
 * @param {object} p
 * @param {string} p.chainId
 * @param {string} p.rollupId
 * @param {{batchIndex:number, status?:string, inboxStart:number, inboxEnd:number, prevStateRoot:string,
 *   stateRoot:string, withdrawalsRoot:string, withdrawalsRootReduced?:boolean, dataHash:string}} p.batch
 * @param {string} p.accFrom inbox accumulator after post inboxStart (hex)
 * @param {{id:string, balance:string, nonce:string}[]} p.preState
 * @param {{seq:number, height:bigint|string|number, poster:string, payload:Uint8Array}[]} p.entries
 * @param {object} p.anchor settlement receipt
 * @param {string} p.creatorPublicKey ML-DSA-87 public key (hex)
 */
export function buildProofBundle({ chainId, rollupId, batch, accFrom, preState, entries, anchor, creatorPublicKey }) {
  const claim = {
    chainId, rollupId, batchIndex: Number(batch.batchIndex), status: batch.status ?? "",
    inboxStart: Number(batch.inboxStart), inboxEnd: Number(batch.inboxEnd),
    prevStateRoot: lowerHex(batch.prevStateRoot), stateRoot: lowerHex(batch.stateRoot),
    withdrawalsRoot: lowerHex(batch.withdrawalsRoot), withdrawalsRootReduced: Boolean(batch.withdrawalsRootReduced),
    dataHash: lowerHex(batch.dataHash),
  };
  const inputs = {
    accFrom: lowerHex(accFrom),
    entries: entries.map((e) => ({ seq: Number(e.seq), height: String(e.height), poster: e.poster, payload: bytesToHex(e.payload) })),
  };
  const r = replayDetailed({ chainId, rollupId }, ledgerOf(preState), entriesOf(inputs));
  if (bytesToHex(r.stateRoot) !== claim.stateRoot || !withdrawalsRootMatches(claim.withdrawalsRoot, r.withdrawalsRoot, claim.withdrawalsRootReduced)) {
    throw new Error(`batch ${claim.batchIndex}: the inputs on the pre-state do not re-execute to the claimed roots (got state root ${bytesToHex(r.stateRoot)})`);
  }
  const parts = {
    "batch.json": JSON.stringify(claim),
    "pre-state.json": JSON.stringify({ accounts: preState.map((a) => ({ id: lowerHex(a.id), balance: String(a.balance), nonce: String(a.nonce) })) }),
    "inputs.json": JSON.stringify(inputs),
    "anchor.json": JSON.stringify({ receipt: anchor, creatorPublicKey: lowerHex(creatorPublicKey) }),
  };
  const bundle = {
    type: BUNDLE_TYPE,
    version: BUNDLE_VERSION,
    chainId, rollupId, batchIndex: claim.batchIndex,
    roots: { prevStateRoot: claim.prevStateRoot, stateRoot: claim.stateRoot, withdrawalsRoot: claim.withdrawalsRoot },
    anchorRef: {
      layerId: anchor.layerId, layerHeight: anchor.layerHeight, mainChainHeight: anchor.mainChainHeight,
      pqcSignatureSha256: hashHex(String(anchor.pqcSignature)),
    },
    manifest: PART_NAMES.map((path) => ({ path, sha256: hashHex(parts[path]), bytes: enc.encode(parts[path]).length })),
    parts,
  };
  const v = verifyProofBundle(bundle);
  if (!v.valid) throw new Error(`batch ${claim.batchIndex}: the bundle does not verify: ${v.reason}`);
  return bundle;
}

/**
 * Verify a bundle offline. Never throws.
 * @returns {{ valid: boolean, checks: Record<string, boolean>, reason?: string, reexec?: object }}
 * `checks` holds the checks that ran: after the first false nothing else is set.
 */
export function verifyProofBundle(bundle) {
  const checks = {};
  const out = { valid: false, checks };
  const fail = (key, reason) => { checks[key] = false; out.reason = reason; return out; };
  try {
    // format
    if (!isObj(bundle) || bundle.type !== BUNDLE_TYPE) return fail("format", `not a ${BUNDLE_TYPE}`);
    if (bundle.version !== BUNDLE_VERSION) return fail("format", `unsupported bundle version ${JSON.stringify(bundle.version)} (this verifier reads ${BUNDLE_VERSION})`);
    if (!isObj(bundle.parts) || !isObj(bundle.roots) || !isObj(bundle.anchorRef) || !Array.isArray(bundle.manifest)) return fail("format", "parts, manifest, roots or anchorRef is missing");
    const names = Object.keys(bundle.parts).sort();
    if (names.join("\n") !== [...PART_NAMES].sort().join("\n")) return fail("format", `the parts must be exactly ${PART_NAMES.join(", ")}; got ${names.join(", ") || "none"}`);
    if (bundle.manifest.map((m) => m?.path).join("\n") !== PART_NAMES.join("\n")) return fail("format", `the manifest must list ${PART_NAMES.join(", ")} in that order`);
    for (const n of PART_NAMES) if (typeof bundle.parts[n] !== "string") return fail("format", `part ${n} is not carried as text`);
    checks.format = true;

    // partHashes
    for (const m of bundle.manifest) {
      const text = bundle.parts[m.path];
      if (hashHex(text) !== m.sha256) return fail("partHashes", `${m.path}: SHA-256 ${hashHex(text)} is not the manifest's ${m.sha256}`);
      if (enc.encode(text).length !== m.bytes) return fail("partHashes", `${m.path}: ${enc.encode(text).length} bytes, the manifest says ${m.bytes}`);
    }
    checks.partHashes = true;

    // rootChain
    const p = {};
    for (const n of PART_NAMES) {
      try { p[n] = JSON.parse(bundle.parts[n]); } catch { return fail("rootChain", `${n} is not JSON`); }
    }
    const claim = p["batch.json"];
    const { receipt, creatorPublicKey } = p["anchor.json"] ?? {};
    if (!isObj(claim) || !isObj(receipt) || !Array.isArray(p["pre-state.json"]?.accounts) || !Array.isArray(p["inputs.json"]?.entries)) {
      return fail("rootChain", "a part does not have its fields");
    }
    for (const k of ["chainId", "rollupId", "batchIndex"]) {
      if (claim[k] !== bundle[k]) return fail("rootChain", `the batch claim's ${k} ${JSON.stringify(claim[k])} is not the header's ${JSON.stringify(bundle[k])}`);
    }
    for (const k of ["prevStateRoot", "stateRoot", "withdrawalsRoot"]) {
      if (lowerHex(claim[k]) !== lowerHex(bundle.roots[k])) return fail("rootChain", `the header's ${k} is not the batch claim's`);
    }
    if (!HEX64.test(lowerHex(claim.prevStateRoot)) || !HEX64.test(lowerHex(claim.stateRoot))) return fail("rootChain", "prevStateRoot and stateRoot must be 32-byte hex");
    if (bundle.batchIndex === 0 && (lowerHex(claim.prevStateRoot) !== EMPTY_ROOT || Number(claim.inboxStart) !== 0)) {
      return fail("rootChain", "batch 0 starts from genesis: its prevStateRoot must be the empty-ledger root and its inbox must start at 0");
    }
    const pre = ledgerOf(p["pre-state.json"].accounts);
    if (bytesToHex(pre.root()) !== lowerHex(claim.prevStateRoot)) {
      return fail("rootChain", `the pre-state hashes to ${bytesToHex(pre.root())}, not to the claim's prevStateRoot ${claim.prevStateRoot}`);
    }
    if (receipt.rollupId !== bundle.rollupId || Number(receipt.batchIndex) !== bundle.batchIndex) return fail("rootChain", `the anchor is for ${receipt.rollupId} batch ${receipt.batchIndex}, not this batch`);
    if (receipt.chainId !== undefined && receipt.chainId !== bundle.chainId) return fail("rootChain", `the anchor is for chain ${receipt.chainId}`);
    if (lowerHex(receipt.stateRoot) !== lowerHex(claim.stateRoot)) return fail("rootChain", "the anchor signs another state root than the batch claims");
    if (lowerHex(receipt.batchStateRoot) !== lowerHex(claim.stateRoot)) return fail("rootChain", "the anchor's batchStateRoot is not the batch's state root");
    const ref = bundle.anchorRef;
    if (ref.layerId !== receipt.layerId || ref.layerHeight !== receipt.layerHeight || ref.mainChainHeight !== receipt.mainChainHeight) {
      return fail("rootChain", "the header's anchor reference (layer, layer height, main-chain height) is not the bundled anchor");
    }
    if (ref.pqcSignatureSha256 !== hashHex(String(receipt.pqcSignature))) return fail("rootChain", "the header's anchor signature hash is not the bundled anchor's");
    checks.rootChain = true;

    // inputsCommit
    const env = { chainId: bundle.chainId, rollupId: bundle.rollupId };
    const from = Number(claim.inboxStart);
    const to = Number(claim.inboxEnd);
    const entries = entriesOf(p["inputs.json"]);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to < from) return fail("inputsCommit", `bad inbox range ${claim.inboxStart}..${claim.inboxEnd}`);
    if (entries.length !== to - from) return fail("inputsCommit", `${entries.length} posts for inbox range ${from}..${to}`);
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].seq !== from + 1 + i) return fail("inputsCommit", `post ${i} has sequence ${entries[i].seq}, expected ${from + 1 + i}`);
    }
    const accFrom = lowerHex(p["inputs.json"].accFrom);
    const accTo = qledgerAccumulate({ ...env, from: BigInt(from), accFrom, entries });
    const dataHash = bytesToHex(inboxRangeHash({ ...env, from: BigInt(from), to: BigInt(to), accFrom, accTo }));
    if (dataHash !== lowerHex(claim.dataHash)) return fail("inputsCommit", `the posts hash to ${dataHash}, not to the batch's dataHash ${claim.dataHash}`);
    checks.inputsCommit = true;

    // reexec
    const r = replayDetailed(env, pre, entries);
    const gotRoot = bytesToHex(r.stateRoot);
    out.reexec = { stateRoot: gotRoot, withdrawalsRoot: bytesToHex(r.withdrawalsRoot), withdrawals: r.withdrawals.length, executed: r.executed.filter(Boolean).length };
    if (gotRoot !== lowerHex(claim.stateRoot)) return fail("reexec", `re-executing the posts gives state root ${gotRoot}, the batch claims ${claim.stateRoot}`);
    if (!withdrawalsRootMatches(lowerHex(claim.withdrawalsRoot), r.withdrawalsRoot, Boolean(claim.withdrawalsRootReduced))) {
      return fail("reexec", `re-executing the posts gives withdrawals root ${out.reexec.withdrawalsRoot || "(none)"}, the batch claims ${claim.withdrawalsRoot || "(none)"}`);
    }
    checks.reexec = true;

    // anchorSignature
    const version = anchorSignatureVersion(receipt, lowerHex(creatorPublicKey));
    if (!version) return fail("anchorSignature", "the anchor's ML-DSA-87 signature does not verify under the bundled creator key");
    out.signBytes = version;
    checks.anchorSignature = true;
  } catch (err) {
    const next = PROOF_CHECKS.map(([k]) => k).find((k) => checks[k] === undefined) ?? "format";
    return fail(next, `unreadable bundle: ${err?.message ?? err}`);
  }
  out.valid = true;
  return out;
}

const CLAIM_FIELDS = [
  ["prevStateRoot", lowerHex], ["stateRoot", lowerHex], ["withdrawalsRoot", lowerHex], ["dataHash", lowerHex],
  ["inboxStart", Number], ["inboxEnd", Number], ["withdrawalsRootReduced", Boolean],
];

/**
 * Compare a bundle with QoreChain: the batch record must equal the bundle's claim and be final, and
 * the rollup creator's registered ML-DSA-87 key must equal the bundled anchor key. Call it on a
 * bundle that passed verifyProofBundle. `rest` is the RDK RestClient (getBatch, getRollup,
 * getPqcAccount); `chainId` is the chain that client reads.
 * @returns {Promise<{ checks: {chainClaim?: boolean, chainKey?: boolean}, reason?: string, unreachable?: true, pruned?: true, error?: string }>}
 * `unreachable`: a read failed for another reason than "not found"; nothing was decided.
 * `pruned`: getBatch is 404 but an anchor at layer height = batchIndex carries the claimed state
 * root, so the record was pruned after finalization; chainClaim is left unset (not checked).
 */
export async function checkBundleOnChain(bundle, rest, { chainId } = {}) {
  const checks = {};
  const reasons = [];
  let claim, anchor;
  try {
    claim = JSON.parse(bundle.parts["batch.json"]);
    anchor = JSON.parse(bundle.parts["anchor.json"]);
  } catch {
    return { checks: { chainClaim: false, chainKey: false }, reason: "the bundle's parts are unreadable" };
  }
  let batch, rollup, account, anchors;
  try {
    try {
      batch = await rest.getBatch(bundle.rollupId, bundle.batchIndex);
    } catch (err) {
      if (!(isRestNotFound(err) || err?.status === 404)) throw err;
      batch = null;
    }
    rollup = await rest.getRollup(bundle.rollupId);
    account = await rest.getPqcAccount(rollup.creator);
    // 404: never submitted, or pruned after finalized_batch_retention_blocks. Anchors are kept.
    if (!batch) anchors = await rest.getAnchors(anchor.receipt?.layerId ?? bundle.rollupId);
  } catch (err) {
    return { checks: {}, unreachable: true, error: String(err?.message ?? err), reason: `could not read QoreChain: ${err?.message ?? err}` };
  }

  let pruned = false;
  if (chainId !== bundle.chainId) {
    checks.chainClaim = false;
    reasons.push(`the bundle is for chain ${bundle.chainId}, the endpoint serves ${chainId}`);
  } else if (!batch) {
    const a = (anchors ?? []).find((x) => Number(x.layerHeight) === Number(bundle.batchIndex));
    if (a && lowerHex(a.stateRoot) === lowerHex(claim.stateRoot)) {
      // pruned: the chain still anchors this stateRoot, but prevStateRoot, range, dataHash and
      // withdrawalsRoot can no longer be compared. chainClaim stays unset (NOT CHECKED), never VALID.
      pruned = true;
    } else {
      checks.chainClaim = false;
      reasons.push(`the chain has no batch ${bundle.batchIndex} of ${bundle.rollupId} and no anchor of this state root at that height`);
    }
  } else {
    const off = CLAIM_FIELDS.filter(([k, norm]) => norm(batch[k]) !== norm(claim[k])).map(([k]) => k);
    if (batch.status !== "finalized") off.push(`status (${batch.status})`);
    checks.chainClaim = off.length === 0;
    if (off.length) reasons.push(`the chain's batch ${bundle.batchIndex} differs from the claim in ${off.join(", ")}`);
  }

  const chainKey = lowerHex(account?.publicKey);
  checks.chainKey = chainKey !== "" && chainKey === lowerHex(anchor.creatorPublicKey) && anchor.receipt?.creator === rollup.creator;
  if (!checks.chainKey) reasons.push(`the bundled anchor key is not the ML-DSA-87 key the chain registered for the rollup's creator ${rollup.creator}`);
  if (reasons.length) return { checks, reason: reasons.join("; ") };
  return pruned
    ? { checks, pruned: true, reason: `chain claim NOT CHECKED: batch ${bundle.batchIndex}'s record was pruned; the chain's anchor still has its state root, but prevStateRoot, inbox range, dataHash and withdrawalsRoot can no longer be compared` }
    : { checks };
}
