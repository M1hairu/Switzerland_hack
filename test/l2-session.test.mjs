// L2 session grants: the account key signs under bergwacht-l2-session-v1.
// The grant is valid only while height < expiry. A session key cannot mint another session.

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { qledgerKeypairFromSeed, bytesToHex } from "@qorechain/rdk";
import { DOMAIN, signingBytes, signSession, verify, authorize } from "../src/l2-session.mjs";

const chainId = "qorechain-diana";
const rollupId = "bergwacht-session";

const key = () => qledgerKeypairFromSeed(randomBytes(32));

test("session verifies at expiry-1 and fails at expiry", () => {
  const account = key();
  const sessionKey = key();
  const session = signSession({
    chainId, rollupId, account, sessionPublicKey: sessionKey.publicKey, expiry: 100,
  });
  assert.equal(session.domain, DOMAIN);
  assert.equal(DOMAIN, "bergwacht-l2-session-v1");
  assert.equal(session.sessionPublicKey, bytesToHex(sessionKey.publicKey));
  assert.equal(session.expiry, "100");
  assert.equal(verify(session, 99), true);
  assert.equal(verify(session, 0), true);
  assert.equal(verify(session, 100), false);
  assert.equal(verify(session, 101), false);
});

test("a signature by the session key over a new session fails", () => {
  const account = key();
  const sessionKey = key();
  const nextKey = key();
  const fields = {
    domain: DOMAIN,
    chainId,
    rollupId,
    accountId: bytesToHex(account.accountId),
    accountPublicKey: bytesToHex(account.publicKey),
    sessionPublicKey: bytesToHex(nextKey.publicKey),
    expiry: 80,
  };
  const signature = bytesToHex(ml_dsa44.sign(signingBytes(fields), sessionKey.secretKey));
  assert.equal(verify({ ...fields, signature }, 79), false);
});

test("authorize(sessionKey, nextSession) throws", () => {
  const account = key();
  const sessionKey = key();
  const nextKey = key();
  const parent = signSession({
    chainId, rollupId, account, sessionPublicKey: sessionKey.publicKey, expiry: 50,
  });
  const next = {
    domain: DOMAIN,
    chainId,
    rollupId,
    accountId: bytesToHex(account.accountId),
    accountPublicKey: bytesToHex(account.publicKey),
    sessionPublicKey: bytesToHex(nextKey.publicKey),
    expiry: "50",
    signature: bytesToHex(ml_dsa44.sign(signingBytes({
      domain: DOMAIN,
      chainId,
      rollupId,
      accountId: bytesToHex(account.accountId),
      accountPublicKey: bytesToHex(account.publicKey),
      sessionPublicKey: bytesToHex(nextKey.publicKey),
      expiry: 50,
    }), sessionKey.secretKey)),
  };
  assert.throws(() => authorize(sessionKey, next), /session key cannot mint another session/);
  assert.equal(verify(parent, 49), true);
});

test("a signature under another domain is not a session", () => {
  const account = key();
  const sessionKey = key();
  const fields = {
    domain: "bergwacht-l2-other-v1",
    chainId,
    rollupId,
    accountId: bytesToHex(account.accountId),
    accountPublicKey: bytesToHex(account.publicKey),
    sessionPublicKey: bytesToHex(sessionKey.publicKey),
    expiry: 40,
  };
  const signature = bytesToHex(ml_dsa44.sign(signingBytes(fields), account.secretKey));
  assert.equal(verify({ ...fields, signature }, 39), false);
});

test("account id must match the account public key, and a tampered expiry fails", () => {
  const account = key();
  const other = key();
  const sessionKey = key();
  const mismatched = {
    domain: DOMAIN,
    chainId,
    rollupId,
    accountId: bytesToHex(other.accountId),
    accountPublicKey: bytesToHex(account.publicKey),
    sessionPublicKey: bytesToHex(sessionKey.publicKey),
    expiry: 30,
  };
  const signature = bytesToHex(ml_dsa44.sign(signingBytes(mismatched), account.secretKey));
  assert.equal(verify({ ...mismatched, signature }, 29), false);

  const session = signSession({
    chainId, rollupId, account, sessionPublicKey: sessionKey.publicKey, expiry: 30,
  });
  session.expiry = "300";
  assert.equal(verify(session, 29), false);
});
