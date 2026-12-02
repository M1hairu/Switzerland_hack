// #216: a portable proof bundle for one Bergwacht batch. One JSON file carries four parts (the
// batch claim, the pre-state, the inbox inputs, the signed anchor) and a SHA-256 manifest of them;
// verify re-hashes every part, links the roots (pre-state -> prevStateRoot -> stateRoot ->
// withdrawalsRoot -> anchor), re-executes the inputs offline and checks the anchor's ML-DSA-87
// signature. Everything here is offline: a fixture batch built with the RDK, and the committed
// browser bundle web/verify/verify.js run on the same file.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  QledgerLedger, qledgerKeypairFromSeed, signQledgerTx, encodeQledgerTx, encodeQledgerDeposit,
  executeQledger, qledgerAccumulate, inboxRangeHash, generatePqcKeypair, pqcSign, anchorSignBytesV2,
  bytesToHex, hexToBytes, EMPTY_INBOX_ACC, RestClient,
} from "@qorechain/rdk";
import {
  buildProofBundle, verifyProofBundle, checkBundleOnChain, PROOF_CHECKS, CHAIN_CHECKS, PART_NAMES, BUNDLE_TYPE,
} from "../src/proof-bundle.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const sha = (s) => createHash("sha256").update(s).digest("hex");
const seed = (b, n = 32) => new Uint8Array(n).fill(b);
const flipLast = (h) => h.slice(0, -1) + (parseInt(h.at(-1), 16) ^ 1).toString(16);
const clone = (x) => JSON.parse(JSON.stringify(x));

/** One honest batch, built with the RDK: two funded accounts, a deposit, a payment, a withdrawal. */
function fixture() {
  const chainId = "qorechain-diana";
  const rollupId = "bw-fixture-1";
  const env = { chainId, rollupId };
  const ana = qledgerKeypairFromSeed(seed(1));
  const ben = qledgerKeypairFromSeed(seed(2));
  const pre = new QledgerLedger();
  pre.set(ana.accountId, 4_000_000n, 3n);
  pre.set(ben.accountId, 1_000_000n, 0n);
  const preState = pre.accounts().map((a) => ({ id: bytesToHex(a.id), balance: String(a.balance), nonce: String(a.nonce) }));
  const prevStateRoot = bytesToHex(pre.root());

  const inboxStart = 7;
  const entries = [
    { seq: 8, height: 100n, poster: "deposit:qor1depositor", payload: encodeQledgerDeposit(ben.accountId, 2_000_000n) },
    { seq: 9, height: 101n, poster: "qor1ana", payload: encodeQledgerTx(signQledgerTx({ ...env, ...ana, nonce: 3, to: ben.accountId, amount: 1_500_000 })) },
    { seq: 10, height: 102n, poster: "qor1ben", payload: encodeQledgerTx(signQledgerTx({ ...env, ...ben, nonce: 0, recipient: "qor1l9f6jnuwa6amsq6tdp7elu7vkfx0r7rk8q5lq4", amount: 700_000 })) },
  ];
  const accFrom = bytesToHex(new Uint8Array(32).fill(9));
  const accTo = qledgerAccumulate({ chainId, rollupId, from: BigInt(inboxStart), accFrom, entries });
  const dataHash = bytesToHex(inboxRangeHash({ chainId, rollupId, from: BigInt(inboxStart), to: BigInt(inboxStart + entries.length), accFrom, accTo }));
  const post = pre.clone();
  const r = executeQledger(env, post, entries);
  assert.equal(r.withdrawals.length, 1, "fixture has one withdrawal");
  const stateRoot = bytesToHex(r.stateRoot);
  const withdrawalsRoot = bytesToHex(r.withdrawalsRoot);

  const creator = generatePqcKeypair(seed(5));
  const anchorFields = { chainId, layerId: rollupId, layerHeight: 4, stateRoot, validatorSetHash: "", transactionCount: entries.length, compressedStateProof: "" };
  const receipt = {
    version: 2, chainId, rollupId, layerId: rollupId, batchIndex: 4, creator: "qor1creator",
    algorithm: "ML-DSA-87", stateRoot, layerHeight: 4, validatorSetHash: "", mainChainHeight: 11_000_000,
    anchoredAt: 1_796_000_000, pqcSignature: bytesToHex(pqcSign(creator.secretKey, anchorSignBytesV2(anchorFields))),
    batchStateRoot: stateRoot, transactionCount: entries.length, compressedStateProof: "",
  };
  const batch = {
    batchIndex: 4, status: "finalized", inboxStart, inboxEnd: inboxStart + entries.length,
    prevStateRoot, stateRoot, withdrawalsRoot, withdrawalsRootReduced: false, dataHash,
  };
  return { chainId, rollupId, batch, accFrom, preState, entries, anchor: receipt, creatorPublicKey: bytesToHex(creator.publicKey) };
}

const honest = () => buildProofBundle(fixture());
const failedAt = (v) => Object.keys(v.checks).find((k) => v.checks[k] === false);

test("build: one file, four parts, a SHA-256 manifest of each part, the root chain in the header", () => {
  const f = fixture();
  const b = buildProofBundle(f);
  assert.equal(b.type, BUNDLE_TYPE);
  assert.equal(BUNDLE_TYPE, "bergwacht-proof-bundle");
  assert.equal(b.version, 1);
  assert.deepEqual(Object.keys(b.parts).sort(), [...PART_NAMES].sort());
  assert.deepEqual(b.manifest.map((m) => m.path), PART_NAMES);
  for (const m of b.manifest) {
    assert.equal(typeof b.parts[m.path], "string", `${m.path} is carried as its exact bytes`);
    assert.equal(m.sha256, sha(b.parts[m.path]), `${m.path} hash`);
    assert.equal(m.bytes, Buffer.byteLength(b.parts[m.path]), `${m.path} size`);
  }
  assert.deepEqual(b.roots, { prevStateRoot: f.batch.prevStateRoot, stateRoot: f.batch.stateRoot, withdrawalsRoot: f.batch.withdrawalsRoot });
  assert.equal(b.anchorRef.mainChainHeight, f.anchor.mainChainHeight);
  assert.equal(b.anchorRef.layerHeight, f.anchor.layerHeight);
  assert.equal(b.anchorRef.pqcSignatureSha256, sha(f.anchor.pqcSignature));
  assert.equal(JSON.parse(JSON.stringify(b)).parts["inputs.json"], b.parts["inputs.json"], "survives a JSON round trip");
});

test("verify: the honest bundle re-executes to its claimed roots and every check passes", () => {
  const v = verifyProofBundle(honest());
  assert.equal(v.valid, true, v.reason);
  assert.deepEqual(Object.keys(v.checks), PROOF_CHECKS.map(([k]) => k));
  for (const [k] of PROOF_CHECKS) assert.equal(v.checks[k], true, k);
  assert.equal(v.reexec.stateRoot, fixture().batch.stateRoot);
  assert.equal(v.reexec.withdrawals, 1);
});

test("the build refuses a batch whose inputs do not re-execute to its claimed root", () => {
  const f = fixture();
  f.batch.stateRoot = flipLast(f.batch.stateRoot);
  assert.throws(() => buildProofBundle(f), /re-execut/);
});

for (const name of PART_NAMES) {
  test(`one changed byte in ${name}: the manifest hash no longer matches, NOT VALID`, () => {
    const b = honest();
    const s = b.parts[name];
    const i = s.lastIndexOf("0") >= 0 ? s.lastIndexOf("0") : s.length - 3;
    b.parts[name] = s.slice(0, i) + (s[i] === "0" ? "1" : "0") + s.slice(i + 1);
    const v = verifyProofBundle(b);
    assert.equal(v.valid, false);
    assert.equal(v.checks.partHashes, false);
    assert.match(v.reason, new RegExp(name.replace(".", "\\.")));
  });

  test(`one flipped digit of ${name}'s manifest hash: NOT VALID`, () => {
    const b = honest();
    const m = b.manifest.find((x) => x.path === name);
    m.sha256 = flipLast(m.sha256);
    const v = verifyProofBundle(b);
    assert.equal(v.valid, false);
    assert.equal(v.checks.partHashes, false);
  });
}

/** Change a part, then re-hash it so the manifest agrees: the later checks must still refuse. */
function rehashed(edit) {
  const b = honest();
  const parts = Object.fromEntries(PART_NAMES.map((n) => [n, JSON.parse(b.parts[n])]));
  edit(parts, b);
  for (const n of PART_NAMES) {
    b.parts[n] = JSON.stringify(parts[n]);
    const m = b.manifest.find((x) => x.path === n);
    m.sha256 = sha(b.parts[n]);
    m.bytes = Buffer.byteLength(b.parts[n]);
  }
  return verifyProofBundle(b);
}

test("format: a missing part, an extra part, a wrong type or version are refused", () => {
  const drop = honest();
  delete drop.parts["inputs.json"];
  assert.equal(failedAt(verifyProofBundle(drop)), "format");
  const extra = honest();
  extra.parts["notes.json"] = "{}";
  assert.equal(failedAt(verifyProofBundle(extra)), "format");
  const wrongType = honest();
  wrongType.type = "bergwacht-disclosure-ticket";
  assert.equal(verifyProofBundle(wrongType).valid, false);
  const v2 = honest();
  v2.version = 2;
  assert.equal(failedAt(verifyProofBundle(v2)), "format");
  assert.equal(verifyProofBundle(null).valid, false);
  assert.equal(verifyProofBundle({ type: BUNDLE_TYPE }).valid, false);
});

test("root chain: a pre-state that does not hash to prevStateRoot is refused, even re-hashed", () => {
  const v = rehashed((p) => { p["pre-state.json"].accounts[0].balance = "1"; });
  assert.equal(v.valid, false);
  assert.equal(failedAt(v), "rootChain");
  assert.match(v.reason, /prevStateRoot/);
});

test("root chain: header roots that differ from the batch claim are refused", () => {
  for (const key of ["prevStateRoot", "stateRoot", "withdrawalsRoot"]) {
    const b = honest();
    b.roots[key] = flipLast(b.roots[key]);
    const v = verifyProofBundle(b);
    assert.equal(v.valid, false, key);
    assert.equal(failedAt(v), "rootChain", key);
  }
});

test("root chain: an anchor for another state root, rollup or batch is refused", () => {
  for (const [what, edit] of [
    ["stateRoot", (a) => { a.receipt.stateRoot = flipLast(a.receipt.stateRoot); }],
    ["batchStateRoot", (a) => { a.receipt.batchStateRoot = flipLast(a.receipt.batchStateRoot); }],
    ["rollupId", (a) => { a.receipt.rollupId = "bw-other-1"; }],
    ["batchIndex", (a) => { a.receipt.batchIndex = 5; }],
  ]) {
    const v = rehashed((p) => edit(p["anchor.json"]));
    assert.equal(v.valid, false, what);
    assert.equal(failedAt(v), "rootChain", what);
  }
});

test("anchor reference: a header that points at another anchor than the bundled one is refused", () => {
  for (const key of ["mainChainHeight", "layerHeight", "pqcSignatureSha256"]) {
    const b = honest();
    b.anchorRef[key] = key === "pqcSignatureSha256" ? flipLast(b.anchorRef[key]) : b.anchorRef[key] + 1;
    const v = verifyProofBundle(b);
    assert.equal(v.valid, false, key);
    assert.equal(failedAt(v), "rootChain", key);
  }
});

test("inputs: a dropped, reordered or altered inbox post no longer hashes to the batch's dataHash", () => {
  const dropped = rehashed((p) => { p["inputs.json"].entries.pop(); });
  assert.equal(failedAt(dropped), "inputsCommit");
  const swapped = rehashed((p) => { const e = p["inputs.json"].entries; [e[0].payload, e[1].payload] = [e[1].payload, e[0].payload]; });
  assert.equal(failedAt(swapped), "inputsCommit");
  const poster = rehashed((p) => { p["inputs.json"].entries[1].poster = "qor1mallory"; });
  assert.equal(failedAt(poster), "inputsCommit");
  const acc = rehashed((p) => { p["inputs.json"].accFrom = flipLast(p["inputs.json"].accFrom); });
  assert.equal(failedAt(acc), "inputsCommit");
});

test("re-execution: a claim whose roots the inputs do not reproduce is refused", () => {
  // the batch claim and the header both say another state root; the inputs still hash to dataHash
  const v = rehashed((p, b) => {
    p["batch.json"].stateRoot = flipLast(p["batch.json"].stateRoot);
    p["anchor.json"].receipt.stateRoot = p["batch.json"].stateRoot;
    p["anchor.json"].receipt.batchStateRoot = p["batch.json"].stateRoot;
    b.roots.stateRoot = p["batch.json"].stateRoot;
  });
  assert.equal(failedAt(v), "reexec");
  assert.match(v.reason, /re-execut/);
  const w = rehashed((p, b) => {
    p["batch.json"].withdrawalsRoot = flipLast(p["batch.json"].withdrawalsRoot);
    b.roots.withdrawalsRoot = p["batch.json"].withdrawalsRoot;
  });
  assert.equal(failedAt(w), "reexec");
});

test("anchor signature: a signature or key that does not verify over the new state root is refused", () => {
  const sig = rehashed((p, b) => {
    const r = p["anchor.json"].receipt;
    r.pqcSignature = flipLast(r.pqcSignature.slice(0, 200)) + r.pqcSignature.slice(200);
    b.anchorRef.pqcSignatureSha256 = sha(r.pqcSignature);
  });
  assert.equal(failedAt(sig), "anchorSignature");
  const key = rehashed((p) => { p["anchor.json"].creatorPublicKey = bytesToHex(generatePqcKeypair(seed(6)).publicKey); });
  assert.equal(failedAt(key), "anchorSignature");
});

test("after the first failed check, nothing later is reported as passed", () => {
  const b = honest();
  b.manifest[0].sha256 = flipLast(b.manifest[0].sha256);
  const v = verifyProofBundle(b);
  const keys = PROOF_CHECKS.map(([k]) => k);
  const i = keys.indexOf("partHashes");
  for (const k of keys.slice(i + 1)) assert.equal(v.checks[k], undefined, `${k} not checked`);
});

// --- browser: the committed bundle web/verify/verify.js runs the same check ---

const webBundle = () => import(pathToFileURL(path.join(ROOT, "web/verify/verify.js")).href);

test("browser bundle: chain unreachable -> offline checks pass, chain NOT CHECKED, never a plain VALID", async () => {
  const { verifyFile, kindOf } = await webBundle();
  const b = JSON.parse(JSON.stringify(honest()));
  assert.equal(kindOf(b), "bundle");
  let fetched = 0;
  const got = await verifyFile(b, { mode: "direct", fetch: async () => { fetched++; throw new Error("no network in this test"); } });
  assert.equal(got.kind, "bundle");
  assert.equal(got.valid, false, "not VALID without the chain");
  assert.equal(got.verdict, "offline-only");
  assert.ok(fetched > 0, "it tried the chain");
  assert.match(got.reason, /chain NOT CHECKED/);
  assert.deepEqual(got.rows.map((r) => r.key), [...PROOF_CHECKS, ...CHAIN_CHECKS].map(([k]) => k));
  for (const r of got.rows) assert.equal(r.status, PROOF_CHECKS.some(([k]) => k === r.key) ? "valid" : "not-checked", r.key);
});

test("browser bundle: the page's one-bit flip of a bundle gives NOT VALID at the part hash", async () => {
  const { verifyFile, flipOneDigit } = await webBundle();
  const b = honest();
  const flip = flipOneDigit(b);
  assert.notEqual(flip.before, flip.after);
  const got = await verifyFile(flip.file);
  assert.equal(got.valid, false);
  assert.equal(got.rows.find((r) => r.key === "partHashes").status, "not-valid");
  assert.equal(got.rows.find((r) => r.key === "reexec").status, "not-checked");
  assert.equal(verifyProofBundle(b).valid, true, "the flip did not change the original");
});

test("browser bundle: a re-hashed tampered bundle is refused there too", async () => {
  const { verifyFile } = await webBundle();
  const b = honest();
  const inputs = JSON.parse(b.parts["inputs.json"]);
  inputs.entries[1].poster = "qor1mallory";
  b.parts["inputs.json"] = JSON.stringify(inputs);
  b.manifest[PART_NAMES.indexOf("inputs.json")].sha256 = sha(b.parts["inputs.json"]);
  b.manifest[PART_NAMES.indexOf("inputs.json")].bytes = Buffer.byteLength(b.parts["inputs.json"]);
  const got = await verifyFile(b);
  assert.equal(got.valid, false);
  assert.equal(got.rows.find((r) => r.key === "inputsCommit").status, "not-valid");
});

// --- a real batch, bundled read-only from QoreChain testnet by scripts/proof-bundle.mjs ---

const real = readdirSync(path.join(ROOT, "evidence")).filter((f) => /^proof-bundle-.*\.json$/.test(f));

test("evidence: every committed proof bundle verifies offline, and its anchor is the chain receipt shape", { skip: real.length === 0 && "no real bundle committed" }, () => {
  for (const f of real) {
    const b = JSON.parse(readFileSync(path.join(ROOT, "evidence", f), "utf8"));
    const v = verifyProofBundle(b);
    assert.equal(v.valid, true, `${f}: ${v.reason}`);
    const a = JSON.parse(b.parts["anchor.json"]);
    assert.equal(a.receipt.rollupId, b.rollupId);
    assert.equal(a.receipt.chainId, "qorechain-diana");
    assert.equal(f, `proof-bundle-${b.rollupId}-batch${b.batchIndex}.json`);
    // one flipped bit anywhere in a part is refused
    const t = clone(b);
    t.parts["inputs.json"] = t.parts["inputs.json"].replace(/"poster":"q/, '"poster":"x');
    assert.equal(verifyProofBundle(t).valid, false, `${f} tampered`);
  }
});

test("the fixture is not mistaken for the empty inbox", () => {
  assert.notEqual(fixture().accFrom, bytesToHex(EMPTY_INBOX_ACC));
  assert.ok(existsSync(path.join(ROOT, "src/proof-bundle.mjs")));
});

test("verify.html offers every committed proof bundle", () => {
  const html = readFileSync(path.join(ROOT, "web/verify.html"), "utf8");
  for (const f of real) assert.ok(html.includes(`data-file="${f}"`), `verify.html lists ${f}`);
});

test("build takes the inbox accumulator as bytes too (the empty inbox before post 1)", () => {
  const f = fixture();
  const asBytes = buildProofBundle({ ...f, accFrom: Uint8Array.from(Buffer.from(f.accFrom, "hex")) });
  assert.equal(JSON.parse(asBytes.parts["inputs.json"]).accFrom, f.accFrom);
  assert.equal(verifyProofBundle(asBytes).valid, true);
});

// --- #216 rework: the anchor signs only the new state root; the rest of the claim is bound only by
// comparing it with the chain's batch record, and the bundled key with the chain's creator key ---

const CHAIN = JSON.parse(readFileSync(path.join(ROOT, "test/fixtures/proof-bundle/chain.json"), "utf8"));

/** A fetch that answers from the recorded testnet responses (read-only GETs, recorded once). */
function recordedFetch(overrides = {}) {
  const calls = [];
  const f = async (url) => {
    const p = String(url).replace(/^https?:\/\/[^/]+/, "");
    calls.push(p);
    const r = overrides[p] ?? CHAIN.responses[p];
    if (!r) return new Response(JSON.stringify({ code: 5, message: "not found" }), { status: 404 });
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
  };
  f.calls = calls;
  return f;
}
const recordedRest = (overrides) => new RestClient(CHAIN.rest, { fetch: recordedFetch(overrides) });

/** The chain's view of a bundle's own claim, as RestClient maps it (for the fixture rollup). */
function mockRest(b, { claim = {}, publicKey, fail } = {}) {
  const c = { ...JSON.parse(b.parts["batch.json"]), ...claim };
  const a = JSON.parse(b.parts["anchor.json"]);
  const reject = async () => { throw new TypeError("fetch failed"); };
  return {
    getBatch: fail ? reject : async (id, i) => ({ rollupId: id, batchIndex: i, ...c }),
    getRollup: fail ? reject : async (id) => ({ rollupId: id, creator: a.receipt.creator, layerId: a.receipt.layerId }),
    getPqcAccount: fail ? reject : async (addr) => ({ address: addr, publicKey: publicKey ?? a.creatorPublicKey }),
  };
}

/**
 * The reviewer's forgery: genuine receipt and key, pre-state := the real post-batch state, zero
 * posts, prevStateRoot = stateRoot, no withdrawals. Self-consistent, so every offline check passes.
 */
function emptyHistoryForgery(b) {
  const f = clone(b);
  const claim = JSON.parse(f.parts["batch.json"]);
  const inputs = JSON.parse(f.parts["inputs.json"]);
  const env = { chainId: f.chainId, rollupId: f.rollupId };
  const ledger = new QledgerLedger();
  for (const a of JSON.parse(f.parts["pre-state.json"]).accounts) ledger.set(hexToBytes(a.id), BigInt(a.balance), BigInt(a.nonce));
  executeQledger(env, ledger, inputs.entries.map((e) => ({ seq: e.seq, height: BigInt(e.height), poster: e.poster, payload: hexToBytes(e.payload) })));
  const acc = inputs.accFrom;
  const at = BigInt(claim.inboxEnd);
  const forged = {
    ...claim, inboxStart: claim.inboxEnd, prevStateRoot: claim.stateRoot, withdrawalsRoot: "",
    dataHash: bytesToHex(inboxRangeHash({ ...env, from: at, to: at, accFrom: acc, accTo: acc })),
  };
  f.parts["batch.json"] = JSON.stringify(forged);
  f.parts["pre-state.json"] = JSON.stringify({ accounts: ledger.accounts().map((a) => ({ id: bytesToHex(a.id), balance: String(a.balance), nonce: String(a.nonce) })) });
  f.parts["inputs.json"] = JSON.stringify({ accFrom: acc, entries: [] });
  f.roots = { prevStateRoot: forged.prevStateRoot, stateRoot: forged.stateRoot, withdrawalsRoot: "" };
  for (const m of f.manifest) { m.sha256 = sha(f.parts[m.path]); m.bytes = Buffer.byteLength(f.parts[m.path]); }
  return f;
}

const realBundle = (n) => JSON.parse(readFileSync(path.join(ROOT, "evidence", `proof-bundle-bergwacht-1-batch${n}.json`), "utf8"));

test("forgery: genuine key, empty history, prevStateRoot = stateRoot passes OFFLINE (the residual is real)", () => {
  for (const b of [honest(), realBundle(8)]) {
    const f = emptyHistoryForgery(b);
    const v = verifyProofBundle(f);
    assert.equal(v.valid, true, `offline cannot see it: ${v.reason}`);
    assert.equal(v.reexec.withdrawals, 0);
  }
});

test("forgery: the chain-claim check refuses it (mocked chain, fixture batch)", async () => {
  const b = honest();
  const f = emptyHistoryForgery(b);
  const c = await checkBundleOnChain(f, mockRest(b), { chainId: f.chainId });
  assert.equal(c.unreachable, undefined);
  assert.equal(c.checks.chainClaim, false);
  assert.match(c.reason, /prevStateRoot|inbox/);
  assert.equal(c.checks.chainKey, true, "the key is genuine: only the claim comparison catches it");
});

test("forgery on the real batches 0 (erases its 2 withdrawals) and 8: refused against the recorded chain", async () => {
  for (const n of [0, 8]) {
    const f = emptyHistoryForgery(realBundle(n));
    const c = await checkBundleOnChain(f, recordedRest(), { chainId: "qorechain-diana" });
    assert.equal(c.checks.chainClaim, false, `batch ${n}`);
    assert.equal(c.checks.chainKey, true, `batch ${n}`);
  }
});

test("chain checks: the honest real bundles equal the recorded chain record and creator key", async () => {
  for (const n of [0, 8]) {
    const c = await checkBundleOnChain(realBundle(n), recordedRest(), { chainId: "qorechain-diana" });
    assert.deepEqual(c.checks, { chainClaim: true, chainKey: true }, `batch ${n}: ${c.reason}`);
  }
});

test("chain checks: each claim field, a non-final batch, another chain or another key is refused", async () => {
  const b = honest();
  const ok = await checkBundleOnChain(b, mockRest(b), { chainId: b.chainId });
  assert.deepEqual(ok.checks, { chainClaim: true, chainKey: true }, ok.reason);
  const c = JSON.parse(b.parts["batch.json"]);
  for (const [field, value] of [
    ["prevStateRoot", flipLast(c.prevStateRoot)], ["stateRoot", flipLast(c.stateRoot)],
    ["withdrawalsRoot", flipLast(c.withdrawalsRoot)], ["dataHash", flipLast(c.dataHash)],
    ["inboxStart", c.inboxStart + 1], ["inboxEnd", c.inboxEnd + 1], ["status", "submitted"],
    ["withdrawalsRootReduced", true],
  ]) {
    const r = await checkBundleOnChain(b, mockRest(b, { claim: { [field]: value } }), { chainId: b.chainId });
    assert.equal(r.checks.chainClaim, false, field);
  }
  const other = await checkBundleOnChain(b, mockRest(b), { chainId: "qorechain-other" });
  assert.equal(other.checks.chainClaim, false);
  const key = await checkBundleOnChain(b, mockRest(b, { publicKey: bytesToHex(generatePqcKeypair(seed(6)).publicKey) }), { chainId: b.chainId });
  assert.equal(key.checks.chainKey, false);
  assert.match(key.reason, /key/);
});

test("chain checks: an unreachable chain is 'not checked', a missing batch is refused", async () => {
  const b = honest();
  const down = await checkBundleOnChain(b, mockRest(b, { fail: true }), { chainId: b.chainId });
  assert.equal(down.unreachable, true);
  assert.deepEqual(down.checks, {});
  // a batch the chain does not have (404) and no anchor at that height: refused, not "not checked"
  const NOBATCH = { "/qorechain/rdk/v1/batch/bergwacht-1/8": { status: 404, body: { code: 5, message: "batch not found" } } };
  const gone = await checkBundleOnChain(realBundle(8), recordedRest({ ...NOBATCH, "/qorechain/multilayer/v1/anchors/bergwacht-1": { status: 200, body: { anchors: [] } } }), { chainId: "qorechain-diana" });
  assert.equal(gone.unreachable, undefined);
  assert.equal(gone.checks.chainClaim, false);
  assert.match(gone.reason, /no batch|not found/i);
  // pruned: 404, but the chain still anchors this state root at that height -> chain claim NOT CHECKED, never VALID
  const ANCHOR8 = { status: 200, body: { anchors: [{ layer_id: "bergwacht-1", layer_height: "8", state_root: Buffer.from(realBundle(8).roots.stateRoot, "hex").toString("base64"), main_chain_height: "11140147" }] } };
  const pruned = await checkBundleOnChain(realBundle(8), recordedRest({ ...NOBATCH, "/qorechain/multilayer/v1/anchors/bergwacht-1": ANCHOR8 }), { chainId: "qorechain-diana" });
  assert.equal(pruned.pruned, true);
  assert.equal(pruned.checks.chainClaim, undefined);
  assert.equal(pruned.checks.chainKey, true);
  assert.match(pruned.reason, /pruned/);
  // an anchor at that height with another state root (a relabelled bundle): refused
  const ANCHOR8_OTHER = { status: 200, body: { anchors: [{ ...ANCHOR8.body.anchors[0], state_root: Buffer.alloc(32, 7).toString("base64") }] } };
  const relabel = await checkBundleOnChain(realBundle(8), recordedRest({ ...NOBATCH, "/qorechain/multilayer/v1/anchors/bergwacht-1": ANCHOR8_OTHER }), { chainId: "qorechain-diana" });
  assert.equal(relabel.checks.chainClaim, false);
  // the empty-history forgery of a pruned batch is not VALID either: same NOT CHECKED
  const fp = await checkBundleOnChain(emptyHistoryForgery(realBundle(8)), recordedRest({ ...NOBATCH, "/qorechain/multilayer/v1/anchors/bergwacht-1": ANCHOR8 }), { chainId: "qorechain-diana" });
  assert.equal(fp.pruned, true);
  assert.notEqual(fp.checks.chainClaim, true);
});

test("browser bundle: a pruned batch record is 'offline checks passed, chain NOT CHECKED', not NOT VALID", async () => {
  const { verifyFile } = await webBundle();
  const b = realBundle(8);
  const fetch = recordedFetch({
    "/qorechain/rdk/v1/batch/bergwacht-1/8": { status: 404, body: { code: 5, message: "batch not found" } },
    "/qorechain/multilayer/v1/anchors/bergwacht-1": { status: 200, body: { anchors: [{ layer_id: "bergwacht-1", layer_height: "8", state_root: Buffer.from(b.roots.stateRoot, "hex").toString("base64"), main_chain_height: "11140147" }] } },
  });
  const got = await verifyFile(b, { fetch, mode: "direct" });
  assert.equal(got.valid, false);
  assert.equal(got.verdict, "offline-only");
  assert.match(got.reason, /pruned/);
  assert.equal(got.rows.find((r) => r.key === "chainClaim").status, "not-checked");
  assert.equal(got.rows.find((r) => r.key === "chainKey").status, "valid");
});

test("batch 0: prevStateRoot must be the empty-ledger root and the inbox must start at 0 (kills the batch-0 forgery offline)", () => {
  const f = emptyHistoryForgery(realBundle(0));
  const v = verifyProofBundle(f);
  assert.equal(v.valid, false);
  assert.equal(failedAt(v), "rootChain");
  assert.match(v.reason, /batch 0/);
  // a fixture batch relabelled as batch 0 (non-empty pre-state, inbox start 7) is refused too
  const r = rehashed((p, b) => {
    p["batch.json"].batchIndex = 0;
    p["anchor.json"].receipt.batchIndex = 0;
    b.batchIndex = 0;
  });
  assert.equal(failedAt(r), "rootChain");
  assert.match(r.reason, /batch 0/);
  assert.equal(verifyProofBundle(realBundle(0)).valid, true, "the genuine batch 0 still verifies");
});

test("browser bundle: a real bundle against the recorded chain is VALID with the two chain rows", async () => {
  const { verifyFile } = await webBundle();
  const fetch = recordedFetch();
  const got = await verifyFile(realBundle(8), { fetch, mode: "direct" });
  assert.equal(got.valid, true, got.reason);
  assert.equal(got.verdict, "valid");
  assert.deepEqual(got.rows.map((r) => r.key), [...PROOF_CHECKS, ...CHAIN_CHECKS].map(([k]) => k));
  assert.ok(got.rows.every((r) => r.status === "valid"));
  assert.ok(fetch.calls.includes("/qorechain/rdk/v1/batch/bergwacht-1/8"));
  assert.ok(fetch.calls.some((p) => p.startsWith("/qorechain/pqc/v1/account/")));
  assert.ok(got.reads.length >= 3);
});

test("browser bundle: the empty-history forgery is NOT VALID at the chain claim", async () => {
  const { verifyFile } = await webBundle();
  const got = await verifyFile(emptyHistoryForgery(realBundle(8)), { fetch: recordedFetch(), mode: "direct" });
  assert.equal(got.valid, false);
  assert.equal(got.verdict, "not-valid");
  assert.equal(got.rows.find((r) => r.key === "reexec").status, "valid");
  assert.equal(got.rows.find((r) => r.key === "chainClaim").status, "not-valid");
});

test("inputs: posts labelled with the wrong inbox sequence are refused (the accumulator does not hash the label)", () => {
  const v = rehashed((p) => { for (const e of p["inputs.json"].entries) e.seq += 1; });
  assert.equal(failedAt(v), "inputsCommit");
  assert.match(v.reason, /sequence/);
});

test("root chain: an anchor receipt for another chain id is refused", () => {
  const v = rehashed((p) => { p["anchor.json"].receipt.chainId = "qorechain-other"; });
  assert.equal(failedAt(v), "rootChain");
  assert.match(v.reason, /chain/);
});
