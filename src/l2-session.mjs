// L2 session grants. The account key (ML-DSA-44) signs under bergwacht-l2-session-v1.
// The payload names the session public key and an expiry height. verify accepts the
// grant only while height < expiry and only on the chain and rollup it names.
// A signature under any other domain is not a session.
// A session key cannot mint another session: authorize throws, and a signature by the
// session key over a grant for the account key does not verify.
// src/replay.mjs does not consume this post.

import { createHash } from "node:crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { bytesToHex, hexToBytes, qledgerAccountId } from "@qorechain/rdk";

export const DOMAIN = "bergwacht-l2-session-v1";

const enc = new TextEncoder();
const sha256 = (s) => new Uint8Array(createHash("sha256").update(s).digest());

function canonExpiry(expiry) {
  if (typeof expiry !== "bigint" && typeof expiry !== "number" && typeof expiry !== "string") {
    throw new Error("expiry height must be an integer");
  }
  if (typeof expiry === "number" && !Number.isInteger(expiry)) throw new Error("expiry height must be an integer");
  const n = BigInt(expiry);
  if (n < 0n) throw new Error("expiry height must be >= 0");
  return n.toString(10);
}

function fieldsOf(input) {
  return {
    domain: String(input.domain),
    chainId: String(input.chainId),
    rollupId: String(input.rollupId),
    accountId: String(input.accountId).toLowerCase(),
    accountPublicKey: String(input.accountPublicKey).toLowerCase(),
    sessionPublicKey: String(input.sessionPublicKey).toLowerCase(),
    expiry: canonExpiry(input.expiry),
  };
}

/** SHA-256 of the domain-separated session payload. */
export function signingBytes(input) {
  const s = fieldsOf(input);
  return sha256(enc.encode(
    `${s.domain}|${s.chainId}|${s.rollupId}|${s.accountId}|${s.accountPublicKey}|${s.sessionPublicKey}|${s.expiry}`,
  ));
}

/**
 * Account key signs a session grant.
 * @param {object} p
 * @param {{publicKey: Uint8Array, secretKey: Uint8Array, accountId?: Uint8Array}} p.account
 * @param {Uint8Array} p.sessionPublicKey
 * @param {number|bigint|string} p.expiry height; the grant is valid only while height < expiry
 */
export function signSession({ chainId, rollupId, account, sessionPublicKey, expiry }) {
  if (!account?.secretKey || !account.publicKey) throw new Error("account key required");
  const session = {
    domain: DOMAIN,
    chainId,
    rollupId,
    accountId: bytesToHex(account.accountId ?? qledgerAccountId(account.publicKey)),
    accountPublicKey: bytesToHex(account.publicKey),
    sessionPublicKey: bytesToHex(sessionPublicKey),
    expiry: canonExpiry(expiry),
  };
  if (session.accountId !== bytesToHex(qledgerAccountId(account.publicKey))) {
    throw new Error("account id does not match public key");
  }
  session.signature = bytesToHex(ml_dsa44.sign(signingBytes(session), account.secretKey));
  return session;
}

/**
 * Account-key signature over DOMAIN, height < expiry, and the grant names this chain and rollup.
 * @param {{chainId: string, rollupId: string}} where  the chain and rollup doing the verifying
 * @returns {boolean}
 */
export function verify(session, height, { chainId, rollupId } = {}) {
  try {
    if (!session || session.domain !== DOMAIN) return false;
    if (chainId === undefined || rollupId === undefined) return false;
    if (String(session.chainId) !== String(chainId) || String(session.rollupId) !== String(rollupId)) return false;
    const expiry = BigInt(session.expiry);
    const h = BigInt(height);
    if (h < 0n) return false;
    if (h >= expiry) return false;
    const pk = hexToBytes(session.accountPublicKey);
    if (bytesToHex(qledgerAccountId(pk)) !== String(session.accountId).toLowerCase()) return false;
    return ml_dsa44.verify(hexToBytes(session.signature), signingBytes(session), pk);
  } catch {
    return false;
  }
}

/** A session key cannot mint another session. */
export function authorize(sessionKey, nextSession) {
  void sessionKey;
  void nextSession;
  throw new Error("session key cannot mint another session");
}
