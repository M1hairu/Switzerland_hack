// Watchtower core: independent re-execution of a qledger-v1 rollup.
//
// The watchtower keeps its own copy of the rollup state, built only from data on QoreChain:
// for every batch, in order, it reads the inbox range the batch consumed, re-executes it on top
// of the last accepted state, and compares both roots (state and withdrawals) with what the
// operator published. A mismatch yields a fraud proof the chain re-checks on its own.

import { executeQledger, buildQledgerFraudProof, checkQledgerFraud, QledgerLedger, bytesToHex, hexToBytes } from "@qorechain/rdk";
import { CHAIN, ledgerFrom, ledgerToJson } from "./lib.mjs";
import { batchEntries, accAt } from "./inbox.mjs";

const clone = (ledger) => ledgerFrom(ledgerToJson(ledger));
const isRejected = (s) => String(s).toUpperCase().includes("REJECT");

export class Replayer {
  constructor(rollupId) {
    this.rollupId = rollupId;
    this.env = { chainId: CHAIN, rollupId };
    this.ledger = new QledgerLedger(); // state after the last accepted batch
    this.done = new Set(); // `${index}@${submittedAt}`
  }

  key(b) {
    return `${b.batchIndex}@${b.submittedAt}`;
  }

  /**
   * Check one batch against independent re-execution.
   * @returns {{ valid: boolean, skipped?: string, entries: object[], honestRoot?: string, proof?: Uint8Array, proofChecks?: boolean }}
   */
  async check(b) {
    if (isRejected(b.status)) return { valid: false, skipped: "already rejected", entries: [] };
    const entries = await batchEntries(this.rollupId, b);
    const next = clone(this.ledger);
    const r = executeQledger(this.env, next, entries);
    const stateOk = bytesToHex(r.stateRoot) === b.stateRoot.toLowerCase();
    const wOk = bytesToHex(r.withdrawalsRoot) === b.withdrawalsRoot.toLowerCase() || b.withdrawalsRootReduced;
    if (stateOk && wOk) {
      this.ledger = next;
      return { valid: true, entries, honestRoot: bytesToHex(r.stateRoot) };
    }
    // Fraud: build the proof from the parent state and the exact inbox range the batch consumed.
    const accFrom = await accAt(this.rollupId, b.inboxStart);
    const { proof, honest } = buildQledgerFraudProof(this.env, clone(this.ledger), accFrom, entries);
    const claim = {
      inboxStart: BigInt(b.inboxStart), inboxEnd: BigInt(b.inboxEnd), dataHash: hexToBytes(b.dataHash),
      prevStateRoot: hexToBytes(b.prevStateRoot), stateRoot: hexToBytes(b.stateRoot), withdrawalsRoot: hexToBytes(b.withdrawalsRoot),
    };
    let proofChecks;
    try {
      proofChecks = checkQledgerFraud(this.env, claim, proof);
    } catch {
      proofChecks = undefined;
    }
    return { valid: false, entries, honestRoot: bytesToHex(honest.stateRoot), proof, proofChecks, stateOk, withdrawalsOk: wOk };
  }
}
