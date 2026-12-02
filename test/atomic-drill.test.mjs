// #217: the operator's wrong root and our watchtower's fraud proof in ONE transaction, signed by the
// watchtower alone (authz MsgExec), so no outside challenger can land in between.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sha256, Secp256k1, Secp256k1Signature } from "@cosmjs/crypto";
import { fromHex } from "@cosmjs/encoding";
import { TxRaw, TxBody, AuthInfo, SignDoc } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { directSignerFromPrivateKey, hybridSignBytes, pqcVerify, HYBRID_SIG_TYPE_URL } from "@qorechain/sdk";
import { ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import {
  qledgerKeypairFromSeed, signQledgerTx, encodeQledgerTx, encodeQledgerDeposit, QledgerLedger,
  EMPTY_INBOX_ACC, inboxAccumulate, checkQledgerFraud, postedDataHash, inboxRangeHash, executeQledger, createRdkRegistry,
} from "@qorechain/rdk";
import { planAtomicDrill, buildMultiSignerHybridTx, decodePqcExtension, grantSubmitMsg, revokeSubmitMsg } from "../src/atomic-drill.mjs";

const env = { chainId: "qorechain-diana", rollupId: "bergwacht-atomic-test" };
const OPERATOR = "qor1mluuy0te6j5fg56p4tfg4s645jczemqn7laxrx";
const WATCHER = "qor1ydnclwx5e88lsetuxfvku9ttejhxpys5h85h3x";

function fixture() {
  const ana = qledgerKeypairFromSeed(new Uint8Array(32).fill(7));
  const ben = qledgerKeypairFromSeed(new Uint8Array(32).fill(9));
  const entries = [
    { poster: "deposit:qor1operator", payload: encodeQledgerDeposit(ana.accountId, 5_000_000), height: 1n },
    { poster: "qor1ana", payload: encodeQledgerTx(signQledgerTx({ ...env, ...ana, nonce: 0, to: ben.accountId, amount: 1_000_000 })), height: 2n },
  ];
  let acc = EMPTY_INBOX_ACC;
  entries.forEach((e, i) => {
    acc = inboxAccumulate({ ...env, prevAcc: acc, sequence: BigInt(i) + 1n, height: e.height, poster: e.poster, dataHash: postedDataHash(e.payload) });
  });
  const dataHash = inboxRangeHash({ ...env, from: 0n, to: BigInt(entries.length), accFrom: EMPTY_INBOX_ACC, accTo: acc });
  const parent = new QledgerLedger();
  const honest = executeQledger(env, parent.clone(), entries);
  const input = {
    rollupId: env.rollupId, batchIndex: 8n, prevStateRoot: parent.root(), stateRoot: honest.stateRoot,
    txCount: BigInt(entries.length), dataHash, withdrawalsRoot: honest.withdrawalsRoot, inboxEnd: BigInt(entries.length),
  };
  return { parent, entries, input, inboxStart: 0n };
}

const registry = createRdkRegistry();

test("plan: watcher signs [MsgExec{operator's wrong-root MsgSubmitBatch}, MsgChallengeBatch], proof decides fraud", () => {
  const f = fixture();
  const d = planAtomicDrill({ env, registry, ...f, accFrom: EMPTY_INBOX_ACC, operator: OPERATOR, watcher: WATCHER });
  assert.equal(d.messages.length, 2);
  const [exec, challenge] = d.messages;
  assert.equal(exec.typeUrl, "/cosmos.authz.v1beta1.MsgExec");
  assert.equal(exec.value.grantee, WATCHER);
  assert.equal(exec.value.msgs.length, 1);
  assert.equal(exec.value.msgs[0].typeUrl, "/qorechain.rdk.v1.MsgSubmitBatch");
  const submit = registry.decode(exec.value.msgs[0]);
  assert.equal(submit.sequencer, OPERATOR);
  assert.equal(challenge.typeUrl, "/qorechain.rdk.v1.MsgChallengeBatch");
  assert.equal(challenge.value.challenger, WATCHER);
  assert.equal(BigInt(challenge.value.batchIndex), 8n);
  assert.equal(BigInt(submit.batchIndex), 8n);
  // exactly one bit of the state root differs from the honest one; withdrawals root untouched
  const a = submit.stateRoot, b = f.input.stateRoot;
  let bits = 0;
  for (let i = 0; i < 32; i++) { let x = a[i] ^ b[i]; while (x) { bits += x & 1; x >>= 1; } }
  assert.equal(bits, 1);
  assert.deepEqual(Uint8Array.from(submit.withdrawalsRoot), Uint8Array.from(f.input.withdrawalsRoot));
  assert.equal(d.proofChecks, true);
  // the proof decides independently: fraud against the lie, no fraud against the honest root
  const claim = { inboxStart: 0n, inboxEnd: f.input.inboxEnd, dataHash: f.input.dataHash, prevStateRoot: f.input.prevStateRoot, withdrawalsRoot: f.input.withdrawalsRoot };
  assert.equal(checkQledgerFraud(env, { ...claim, stateRoot: submit.stateRoot }, d.proof), true);
  assert.equal(checkQledgerFraud(env, { ...claim, stateRoot: f.input.stateRoot }, d.proof), false);
  // the whole tx body encodes with the RDK registry (authz types included)
  assert.doesNotThrow(() => d.messages.map((m) => registry.encodeAsAny(m)));
});

test("grant is MsgSubmitBatch-only with an expiry; revoke names the same type", () => {
  const exp = new Date("2026-12-02T14:00:00Z");
  const g = grantSubmitMsg({ granter: OPERATOR, grantee: WATCHER, expiration: exp });
  assert.equal(g.typeUrl, "/cosmos.authz.v1beta1.MsgGrant");
  assert.equal(g.value.grant.authorization.typeUrl, "/cosmos.authz.v1beta1.GenericAuthorization");
  assert.match(Buffer.from(g.value.grant.authorization.value).toString("latin1"), /\/qorechain\.rdk\.v1\.MsgSubmitBatch$/);
  assert.equal(g.value.grant.expiration.seconds, BigInt(exp.getTime() / 1000));
  assert.doesNotThrow(() => registry.encodeAsAny(g));
  const r = revokeSubmitMsg({ granter: OPERATOR, grantee: WATCHER });
  assert.equal(r.value.msgTypeUrl, "/qorechain.rdk.v1.MsgSubmitBatch");
});

test("plan refuses a plan whose root is not the honest one (nothing to prove against)", () => {
  const f = fixture();
  const bad = { ...f, input: { ...f.input, stateRoot: f.input.stateRoot.map((x, i) => (i === 0 ? x ^ 0x80 : x)) } };
  assert.throws(() => planAtomicDrill({ env, registry, ...bad, accFrom: EMPTY_INBOX_ACC, operator: OPERATOR, watcher: WATCHER }), /honest/);
  const badW = { ...f, input: { ...f.input, withdrawalsRoot: new Uint8Array(32).fill(1) } };
  assert.throws(() => planAtomicDrill({ env, registry, ...badW, accFrom: EMPTY_INBOX_ACC, operator: OPERATOR, watcher: WATCHER }), /honest/);
});

test("N-signer hybrid tx (probe form): both secp256k1 and both ML-DSA-87 signatures verify", async () => {
  const f = fixture();
  const d = planAtomicDrill({ env, registry, ...f, accFrom: EMPTY_INBOX_ACC, operator: OPERATOR, watcher: WATCHER });
  d.messages = [d.submit, d.messages[1]];
  const keys = [fromHex("11".repeat(32)), fromHex("22".repeat(32))];
  const signers = [];
  for (const [i, k] of keys.entries()) {
    const signer = await directSignerFromPrivateKey(k, "qor");
    const pqc = ml_dsa87.keygen(new Uint8Array(32).fill(i + 1));
    signers.push({ signer, pqcKeypair: { publicKey: pqc.publicKey, secretKey: pqc.secretKey }, accountNumber: 100n + BigInt(i), sequence: 5n + BigInt(i) });
  }
  const fee = { amount: [{ denom: "uqor", amount: "300000" }], gas: "2000000" };
  const built = await buildMultiSignerHybridTx({ registry, messages: d.messages, fee, chainId: env.chainId, signers, signBytesVersion: "v2" });
  const raw = TxRaw.decode(built.txRawBytes);
  assert.equal(raw.signatures.length, 2);
  const auth = AuthInfo.decode(raw.authInfoBytes);
  assert.equal(auth.signerInfos.length, 2);
  assert.deepEqual(auth.signerInfos.map((s) => s.sequence), [5n, 6n]);
  assert.equal(auth.fee.gasLimit, 2000000n);
  const body = TxBody.decode(raw.bodyBytes);
  assert.deepEqual(body.messages.map((m) => m.typeUrl), ["/qorechain.rdk.v1.MsgSubmitBatch", "/qorechain.rdk.v1.MsgChallengeBatch"]);
  assert.equal(body.extensionOptions.length, 2);
  // PQC: each signer signed the body WITHOUT the extensions, framed with the authInfo bytes
  const b0 = TxBody.encode({ ...body, extensionOptions: [] }).finish();
  const msg = hybridSignBytes("v2", env.chainId, b0, raw.authInfoBytes);
  for (const [i, ext] of body.extensionOptions.entries()) {
    assert.equal(ext.typeUrl, HYBRID_SIG_TYPE_URL);
    const sig = decodePqcExtension(ext.value);
    assert.equal(pqcVerify(signers[i].pqcKeypair.publicKey, msg, sig), true, `ML-DSA-87 #${i}`);
    assert.equal(pqcVerify(signers[1 - i].pqcKeypair.publicKey, msg, sig), false);
  }
  // classical: SIGN_MODE_DIRECT over the FINAL body, each with its own account number
  for (const [i, s] of signers.entries()) {
    const [acct] = await s.signer.getAccounts();
    const doc = SignDoc.encode(SignDoc.fromPartial({ bodyBytes: raw.bodyBytes, authInfoBytes: raw.authInfoBytes, chainId: env.chainId, accountNumber: s.accountNumber })).finish();
    const ok = await Secp256k1.verifySignature(Secp256k1Signature.fromFixedLength(raw.signatures[i]), sha256(doc), acct.pubkey);
    assert.equal(ok, true, `secp256k1 #${i}`);
  }
});
