// Atomic fraud drill (#217): the operator's wrong root and our watchtower's fraud proof travel in
// ONE QoreChain transaction. Messages of a tx run in order, so the batch exists when the challenge
// runs, and no outside challenger can land between them. It is a drill: the lie is deliberate, the
// operator's bond is slashed, and the evidence says so.
//
// Why authz and not two signers: Diana runs hybrid_signature_mode=required and a tx carries at most
// ONE PQC extension, which the chain checks against every PQC-registered signer
// (scripts/cosigner-probe.mjs: a classical-only co-signer is refused, code 21). So two hybrid
// accounts cannot co-sign one tx. Instead the operator grants the watcher MsgSubmitBatch only
// (MsgGrant, hybrid-signed, short expiry), and the watcher alone signs
//   [ MsgExec{ MsgSubmitBatch(sequencer = operator, wrong root) }, MsgChallengeBatch(watcher) ].
//
// buildMultiSignerHybridTx stays: it is the N-signer form of the SDK's single-signer contract
//   B0 = TxBody without extensions;  A = AuthInfo with N signer infos (SIGN_MODE_DIRECT)
//   PQC signers: ML-DSA-87 over hybridSignBytes(B0, A) → extension_options
//   each signer i: secp256k1 over SignDoc(B0 + extensions, A, chainId, acct_i)
// and the probe uses it to show the chain refuses a classical-only co-signer.

import { TxRaw, TxBody } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { SignMode } from "cosmjs-types/cosmos/tx/signing/v1beta1/signing";
import { makeAuthInfoBytes, encodePubkey } from "@cosmjs/proto-signing";
import { encodeSecp256k1Pubkey } from "@cosmjs/amino";
import { fromBase64 } from "@cosmjs/encoding";
import {
  hybridSignBytes, pqcSign, buildHybridSignatureExtension, encodeHybridExtension, AlgorithmDilithium5,
} from "@qorechain/sdk";
import {
  submitBatchMsg, challengeBatchMsg, buildQledgerFraudProof, checkQledgerFraud, bytesToHex,
} from "@qorechain/rdk";
import { GenericAuthorization } from "cosmjs-types/cosmos/authz/v1beta1/authz";
import { forgeRoot } from "./fraud-drill.mjs";

export const SUBMIT_BATCH = "/qorechain.rdk.v1.MsgSubmitBatch";

const hex = (b) => bytesToHex(Uint8Array.from(b));

/**
 * The two messages of the drill, both for the WATCHER to sign. `input` is the honest plan
 * (`planQledgerBatch(...).input`); `parent`/`entries`/`accFrom` what the watchtower replays it from.
 * @returns {{ messages: object[], submit: object, lieInput: object, proof: Uint8Array, honestRoot: string, proofChecks: boolean }}
 */
export function planAtomicDrill({ env, registry, parent, entries, input, inboxStart, accFrom, operator, watcher }) {
  const { proof, honest } = buildQledgerFraudProof(env, parent.clone(), accFrom, entries);
  if (hex(honest.stateRoot) !== hex(input.stateRoot) || hex(honest.withdrawalsRoot) !== hex(input.withdrawalsRoot)) {
    throw new Error("the plan's roots are not the honest replay: refusing to forge on top of them");
  }
  const lieInput = { ...input, stateRoot: forgeRoot(input.stateRoot, "stateRoot") };
  const claim = {
    inboxStart: BigInt(inboxStart), inboxEnd: BigInt(input.inboxEnd), dataHash: input.dataHash,
    prevStateRoot: input.prevStateRoot, stateRoot: lieInput.stateRoot, withdrawalsRoot: lieInput.withdrawalsRoot,
  };
  const proofChecks = checkQledgerFraud(env, claim, proof) === true;
  if (!proofChecks) throw new Error("the fraud proof does not decide the lie: refusing to send");
  const submit = submitBatchMsg({ ...lieInput, sequencer: operator });
  return {
    messages: [
      { typeUrl: "/cosmos.authz.v1beta1.MsgExec", value: { grantee: watcher, msgs: [registry.encodeAsAny(submit)] } },
      challengeBatchMsg({ challenger: watcher, rollupId: input.rollupId, batchIndex: input.batchIndex, proof }),
    ],
    submit, lieInput, proof, honestRoot: hex(honest.stateRoot), proofChecks,
  };
}

/** Operator → watcher: MsgSubmitBatch only, until `expiration` (a Date). */
export function grantSubmitMsg({ granter, grantee, expiration }) {
  const authorization = { typeUrl: "/cosmos.authz.v1beta1.GenericAuthorization", value: GenericAuthorization.encode({ msg: SUBMIT_BATCH }).finish() };
  const seconds = BigInt(Math.floor(expiration.getTime() / 1000));
  return { typeUrl: "/cosmos.authz.v1beta1.MsgGrant", value: { granter, grantee, grant: { authorization, expiration: { seconds, nanos: 0 } } } };
}

export function revokeSubmitMsg({ granter, grantee }) {
  return { typeUrl: "/cosmos.authz.v1beta1.MsgRevoke", value: { granter, grantee, msgTypeUrl: SUBMIT_BATCH } };
}

/** The raw ML-DSA-87 signature inside a PQCHybridSignature extension value (field 2). */
export function decodePqcExtension(value) {
  let i = 0;
  const varint = () => { let x = 0, s = 0, b; do { b = value[i++]; x += (b & 0x7f) * 2 ** s; s += 7; } while (b & 0x80); return x; };
  while (i < value.length) {
    const key = varint(), field = key >>> 3, wire = key & 7;
    if (wire === 0) { varint(); continue; }
    if (wire !== 2) throw new Error(`unexpected wire type ${wire}`);
    const len = varint();
    const bytes = value.slice(i, i + len);
    i += len;
    if (field === 2) return bytes;
  }
  throw new Error("no pqc_signature in the extension");
}

/**
 * Sign one transaction with several hybrid accounts. The first signer pays the fee.
 * @param {{ registry, messages, fee: {amount, gas}, chainId: string, memo?: string,
 *   signers: { signer, pqcKeypair, accountNumber: bigint, sequence: bigint }[], signBytesVersion: "v1"|"v2" }} o
 */
export async function buildMultiSignerHybridTx({ registry, messages, fee, chainId, memo = "", signers, signBytesVersion, pqcFor = signers.map((_, i) => i) }) {
  if (signBytesVersion !== "v1" && signBytesVersion !== "v2") throw new Error("signBytesVersion must be v1 or v2");
  const accounts = [];
  for (const s of signers) accounts.push((await s.signer.getAccounts())[0]);
  const base = TxBody.fromPartial({ messages: messages.map((m) => registry.encodeAsAny(m)), memo });
  const b0 = TxBody.encode(base).finish();
  const authInfoBytes = makeAuthInfoBytes(
    accounts.map((a, i) => ({ pubkey: encodePubkey(encodeSecp256k1Pubkey(a.pubkey)), sequence: BigInt(signers[i].sequence) })),
    fee.amount, BigInt(fee.gas), undefined, undefined, SignMode.SIGN_MODE_DIRECT,
  );
  const pqcSignedMessage = hybridSignBytes(signBytesVersion, chainId, b0, authInfoBytes);
  const extensionOptions = pqcFor.map((i) => signers[i]).map((s) => encodeHybridExtension(buildHybridSignatureExtension({
    algorithmId: AlgorithmDilithium5, signature: pqcSign(s.pqcKeypair.secretKey, pqcSignedMessage),
  })));
  const bodyBytes = TxBody.encode({ ...TxBody.decode(b0), extensionOptions }).finish();
  const signatures = [];
  for (const [i, s] of signers.entries()) {
    const { signature } = await s.signer.signDirect(accounts[i].address, {
      bodyBytes, authInfoBytes, chainId, accountNumber: BigInt(s.accountNumber),
    });
    signatures.push(fromBase64(signature.signature));
  }
  const txRawBytes = TxRaw.encode(TxRaw.fromPartial({ bodyBytes, authInfoBytes, signatures })).finish();
  return { txRawBytes, authInfoBytes, pqcSignedMessage };
}
