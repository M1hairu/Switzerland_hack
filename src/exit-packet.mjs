// Delayed sealed exit: user signs a withdrawal now; tower posts it after releaseHeight.
// Complements bank-send fastexit and on-chain BergwachtExitVault.

import { createHash } from "node:crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { decodeQledgerTx, bytesToHex, hexToBytes, qledgerAccountId } from "@qorechain/rdk";
import { sealEnvelope, openEnvelope } from "@qorechain/rdk";
import { canonical } from "./sealed.mjs";

const enc = new TextEncoder();
export const EXIT_PACKET_PURPOSE = "bergwacht/exit-packet/v1";
export const EXIT_CANCEL_PURPOSE = "bergwacht/exit-cancel/v1";

const sha256hex = (b) => createHash("sha256").update(b).digest("hex");

/**
 * @param {object} p
 * @param {string} p.chainId
 * @param {string} p.rollupId
 * @param {Uint8Array} p.txBytes  signed qledger withdrawal
 * @param {{secretKey: Uint8Array, publicKey: Uint8Array}} p.signer  L2 key (same as tx)
 * @param {string} p.tower  tower bech32 / member id for KEM
 * @param {Uint8Array|string} p.towerKem
 * @param {number|bigint} p.releaseHeight
 * @param {number|bigint} p.seq  packet sequence (higher replaces lower)
 */
export function sealExitPacket({ chainId, rollupId, txBytes, signer, tower, towerKem, releaseHeight, seq, random }) {
  const tx = decodeQledgerTx(txBytes);
  if (!tx || tx.to) throw new Error("exit packet needs a withdrawal (no L2 to)");
  const account = bytesToHex(qledgerAccountId(tx.publicKey, tx.scheme));
  const header = {
    v: "1",
    purpose: EXIT_PACKET_PURPOSE,
    chain_id: chainId,
    rollup_id: rollupId,
    account,
    public_key: bytesToHex(signer.publicKey),
    seq: String(seq),
    nonce: String(tx.nonce),
    release_height: String(releaseHeight),
    tower,
    tower_kem_sha256: sha256hex(typeof towerKem === "string" ? hexToBytes(towerKem) : towerKem),
  };
  const headerBytes = enc.encode(canonical(header));
  const header_sig = bytesToHex(ml_dsa44.sign(headerBytes, signer.secretKey));
  const envelope = sealEnvelope({
    chainId, rollupId, epoch: 0,
    recipients: [{ member: tower, encapsulationKey: towerKem }],
    plaintext: txBytes,
    random,
  });
  return { header, header_sig, envelope: bytesToHex(envelope) };
}

export function checkExitPacketHeader(packet, { chainId, rollupId, tower, towerKem }) {
  const h = packet.header;
  if (!h || h.v !== "1" || h.purpose !== EXIT_PACKET_PURPOSE) throw new Error("EXIT-1 bad header");
  if (h.chain_id !== chainId || h.rollup_id !== rollupId) throw new Error("EXIT-2 wrong chain/rollup");
  if (h.tower !== tower) throw new Error("EXIT-3 wrong tower");
  const want = sha256hex(typeof towerKem === "string" ? hexToBytes(towerKem) : towerKem);
  if (h.tower_kem_sha256 !== want) throw new Error("EXIT-3 kem fingerprint");
  const pk = hexToBytes(h.public_key);
  const account = bytesToHex(qledgerAccountId(pk));
  if (h.account !== account) throw new Error("EXIT-4 account≠key");
  const headerBytes = enc.encode(canonical(h));
  if (!ml_dsa44.verify(hexToBytes(packet.header_sig), headerBytes, pk)) throw new Error("EXIT-5 bad header_sig");
  return h;
}

/**
 * Open and validate for posting at `height`.
 * @returns {{ status: "hold"|"ready"|"stale"|"rejected", txBytes?: Uint8Array, reason?: string }}
 */
export function openExitPacket(packet, { chainId, rollupId, tower, towerKem, towerSk, height, ledgerNonce }) {
  let h;
  try { h = checkExitPacketHeader(packet, { chainId, rollupId, tower, towerKem }); }
  catch (e) { return { status: "rejected", reason: e.message }; }
  if (BigInt(height) < BigInt(h.release_height)) return { status: "hold", reason: "before release_height" };
  let txBytes;
  try {
    txBytes = openEnvelope({
      envelope: hexToBytes(packet.envelope), chainId, rollupId, member: tower, decapsulationKey: towerSk,
    });
  } catch (e) {
    return { status: "rejected", reason: `open: ${e.message}` };
  }
  const tx = decodeQledgerTx(txBytes);
  if (!tx || tx.to) return { status: "rejected", reason: "not a withdrawal" };
  if (String(tx.nonce) !== h.nonce) return { status: "rejected", reason: "nonce≠header" };
  if (ledgerNonce != null && BigInt(ledgerNonce) !== BigInt(tx.nonce)) {
    return { status: "stale", reason: "EXIT-9 ledger nonce moved" };
  }
  return { status: "ready", txBytes };
}

export function makeExitCancel({ chainId, rollupId, signer, seq }) {
  const account = bytesToHex(qledgerAccountId(signer.publicKey));
  const body = {
    v: "1", purpose: EXIT_CANCEL_PURPOSE, chain_id: chainId, rollup_id: rollupId,
    account, public_key: bytesToHex(signer.publicKey), seq: String(seq),
  };
  const sig = bytesToHex(ml_dsa44.sign(enc.encode(canonical(body)), signer.secretKey));
  return { body, sig };
}

export function checkExitCancel(cancel, { chainId, rollupId }) {
  const b = cancel.body;
  if (!b || b.v !== "1" || b.purpose !== EXIT_CANCEL_PURPOSE) throw new Error("EXIT-7 bad cancel");
  if (b.chain_id !== chainId || b.rollup_id !== rollupId) throw new Error("EXIT-7 wrong chain");
  const pk = hexToBytes(b.public_key);
  if (b.account !== bytesToHex(qledgerAccountId(pk))) throw new Error("EXIT-7 account");
  if (!ml_dsa44.verify(hexToBytes(cancel.sig), enc.encode(canonical(b)), pk)) throw new Error("EXIT-7 sig");
  return b;
}
