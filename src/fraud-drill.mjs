// Offline fraud drill: same lie shapes as `bergwacht cheat`, same proof path as `bergwacht watch`.
// Builds a qledger batch, flips one root, proves the lie locally with RDK fraud proofs.
// No chain, no keys from disk.

import { randomBytes } from "node:crypto";
import {
  qledgerKeypairFromSeed, signQledgerTx, encodeQledgerTx, encodeQledgerDeposit,
  QledgerLedger, bytesToHex, hexToBytes, buildQledgerFraudProof, checkQledgerFraud,
  inboxAccumulate, EMPTY_INBOX_ACC, postedDataHash, inboxRangeHash,
} from "@qorechain/rdk";
import { LIE_SHAPES } from "./challenge-clock.mjs";

export { LIE_SHAPES };

/** Flip one byte of a 32-byte root (Uint8Array or 0x-hex). */
export function forgeRoot(root, lie = "stateRoot") {
  if (!LIE_SHAPES[lie]) throw new Error(`unknown lie shape: ${lie}`);
  const bytes = typeof root === "string" ? hexToBytes(root) : Uint8Array.from(root);
  if (bytes.length !== 32) throw new Error(`${lie} must be 32 bytes`);
  const out = bytes.slice();
  out[31] ^= 1;
  return out;
}

function asRootBytes(root) {
  if (root instanceof Uint8Array) return root;
  if (typeof root === "string") return hexToBytes(root);
  throw new Error("root must be hex string or Uint8Array");
}

/** Apply a lie to a submitBatch-shaped input (shallow copy; roots normalized to bytes). */
export function applyLieToBatchInput(input, lie = "stateRoot") {
  if (!LIE_SHAPES[lie]) throw new Error(`unknown lie shape: ${lie}`);
  const next = {
    ...input,
    stateRoot: asRootBytes(input.stateRoot),
    withdrawalsRoot: asRootBytes(input.withdrawalsRoot),
  };
  if (lie === "stateRoot") next.stateRoot = forgeRoot(next.stateRoot, lie);
  else next.withdrawalsRoot = forgeRoot(next.withdrawalsRoot, lie);
  return next;
}

function accumulate(env, entries, accFrom = EMPTY_INBOX_ACC) {
  let acc = accFrom;
  entries.forEach((e, i) => {
    acc = inboxAccumulate({
      ...env,
      prevAcc: acc,
      sequence: BigInt(i) + 1n,
      height: e.height ?? BigInt(i + 1),
      poster: e.poster,
      dataHash: postedDataHash(e.payload),
    });
  });
  return {
    accTo: acc,
    dataHash: inboxRangeHash({
      ...env,
      from: 0n,
      to: BigInt(entries.length),
      accFrom,
      accTo: acc,
    }),
  };
}

/**
 * Build a minimal deposit + transfer + withdrawal inbox and prove both lie shapes.
 * @returns {{ env, honest, proof, proofLen, cases: object[], ms: number }}
 */
export function runOfflineFraudDrill({ seed } = {}) {
  const t0 = Date.now();
  const env = { chainId: "qorechain-diana", rollupId: "bergwacht-fraud-drill" };
  const rng = seed ? (() => { let i = 0; const b = hexToBytes(seed); return (n) => { const o = new Uint8Array(n); for (let j = 0; j < n; j++) o[j] = b[(i++) % b.length]; return o; }; })()
    : (n) => randomBytes(n);
  const ana = qledgerKeypairFromSeed(rng(32));
  const ben = qledgerKeypairFromSeed(rng(32));
  const parent = new QledgerLedger();
  const payout = "qor1l9f6jnuwa6amsq6tdp7elu7vkfx0r7rk8q5lq4";

  const dep = {
    poster: "deposit:qor1operator",
    payload: encodeQledgerDeposit(ana.accountId, 5_000_000),
    height: 1n,
  };
  const payBytes = encodeQledgerTx(signQledgerTx({
    ...env, ...ana, nonce: 0, to: ben.accountId, amount: 1_000_000,
  }));
  const pay = { poster: "qor1ana", payload: payBytes, height: 2n };
  const wBytes = encodeQledgerTx(signQledgerTx({
    ...env, ...ana, nonce: 1, recipient: payout, amount: 500_000,
  }));
  const w = { poster: "qor1ana", payload: wBytes, height: 3n };
  const entries = [dep, pay, w];
  const accFrom = EMPTY_INBOX_ACC;
  const { proof, honest } = buildQledgerFraudProof(env, parent, accFrom, entries);
  const { dataHash } = accumulate(env, entries, accFrom);

  const baseClaim = {
    inboxStart: 0n,
    inboxEnd: BigInt(entries.length),
    dataHash,
    prevStateRoot: parent.root(),
    stateRoot: honest.stateRoot,
    withdrawalsRoot: honest.withdrawalsRoot,
  };

  const honestFraud = checkQledgerFraud(env, baseClaim, proof);
  if (honestFraud !== false) throw new Error("honest claim flagged as fraud");

  const cases = [];
  for (const lie of ["stateRoot", "withdrawalsRoot"]) {
    const lied = applyLieToBatchInput({
      stateRoot: honest.stateRoot,
      withdrawalsRoot: honest.withdrawalsRoot,
    }, lie);
    const claim = {
      ...baseClaim,
      stateRoot: lied.stateRoot,
      withdrawalsRoot: lied.withdrawalsRoot,
    };
    const fraud = checkQledgerFraud(env, claim, proof);
    if (fraud !== true) throw new Error(`${lie} lie not detected by checkQledgerFraud`);
    cases.push({
      lie,
      shape: LIE_SHAPES[lie],
      claimed: {
        stateRoot: bytesToHex(lied.stateRoot),
        withdrawalsRoot: bytesToHex(lied.withdrawalsRoot),
      },
      honest: {
        stateRoot: bytesToHex(honest.stateRoot),
        withdrawalsRoot: bytesToHex(honest.withdrawalsRoot),
      },
      proofChecks: true,
      wouldChallenge: true,
    });
  }

  return {
    type: "bergwacht-fraud-drill",
    env,
    posts: entries.length,
    withdrawals: honest.withdrawals?.length ?? 0,
    proofLen: proof.length,
    honest: {
      stateRoot: bytesToHex(honest.stateRoot),
      withdrawalsRoot: bytesToHex(honest.withdrawalsRoot),
    },
    cases,
    ms: Date.now() - t0,
  };
}
