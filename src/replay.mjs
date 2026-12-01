// Detailed replay of a qledger-v1 inbox, plus the wallet ↔ L2-account link posts.
//
// executeQledger tells us the roots; it does not tell us which posts actually took effect.
// The pairing rule for sealed instructions needs that (a replayed copy of a payment must never
// pair), so we execute entry by entry and record, for every post, whether it changed the state.
//
// Link posts bind a QoreChain wallet (the poster) to an L2 account: the L2 key signs, with
// ML-DSA-44, the wallet's address, chain id and rollup id. Only the holder of the L2 key can make
// one, and copying it to another wallet fails verification because the address is signed.

import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import {
  executeQledger, decodeQledgerTx, decodeQledgerDeposit, qledgerAccountId, qledgerWithdrawalsRoot,
  QledgerLedger, QLEDGER_SCHEME_MLDSA44, QLEDGER_DEPOSIT_POSTER_PREFIX, bytesToHex,
} from "@qorechain/rdk";
import { sha256 } from "./sealed.mjs";

export const LINK_MAGIC = new TextEncoder().encode("BWLK");
const LINK_VERSION = 1;
const PK = 1312; // ML-DSA-44 public key
const SIG = 2420; // ML-DSA-44 signature
const enc = new TextEncoder();

const linkMessage = ({ chainId, rollupId, poster }) =>
  sha256(enc.encode(`bergwacht/link/v1|${chainId}|${rollupId}|${poster}`));

/** A link post: MAGIC | v | ML-DSA-44 public key | signature over (chain, rollup, poster). */
export function encodeLink({ chainId, rollupId, poster, publicKey, secretKey }) {
  const sig = ml_dsa44.sign(linkMessage({ chainId, rollupId, poster }), secretKey);
  const out = new Uint8Array(LINK_MAGIC.length + 1 + PK + SIG);
  out.set(LINK_MAGIC, 0);
  out[LINK_MAGIC.length] = LINK_VERSION;
  out.set(publicKey, LINK_MAGIC.length + 1);
  out.set(sig, LINK_MAGIC.length + 1 + PK);
  return out;
}

/** Verify a link post as posted by `poster`. Returns the linked L2 account id (hex), or undefined. */
export function verifyLink({ chainId, rollupId, poster, payload }) {
  const b = payload;
  if (b.length !== LINK_MAGIC.length + 1 + PK + SIG) return undefined;
  for (let i = 0; i < LINK_MAGIC.length; i++) if (b[i] !== LINK_MAGIC[i]) return undefined;
  if (b[LINK_MAGIC.length] !== LINK_VERSION) return undefined;
  const pk = b.slice(LINK_MAGIC.length + 1, LINK_MAGIC.length + 1 + PK);
  const sig = b.slice(LINK_MAGIC.length + 1 + PK);
  let ok = false;
  try {
    ok = ml_dsa44.verify(sig, linkMessage({ chainId, rollupId, poster }), pk);
  } catch {
    ok = false;
  }
  return ok ? bytesToHex(qledgerAccountId(pk, QLEDGER_SCHEME_MLDSA44)) : undefined;
}

export const isLinkPost = (payload) =>
  payload.length > LINK_MAGIC.length && LINK_MAGIC.every((m, i) => payload[i] === m);

/** The L2 account id (hex) that signed a decoded L2 transaction. */
export const senderOf = (tx) => bytesToHex(qledgerAccountId(tx.publicKey, tx.scheme));

/**
 * Execute entries one by one on `ledger` (mutated), recording what took effect.
 * @param {{chainId: string, rollupId: string}} env
 * @param {QledgerLedger} ledger
 * @param {{poster: string, payload: Uint8Array}[]} entries
 * @param {Map<string,string>} [links] accountIdHex → wallet; updated in place by valid link posts
 * @returns {{ executed: boolean[], withdrawals: object[], stateRoot: Uint8Array, withdrawalsRoot: Uint8Array, links: Map<string,string> }}
 */
export function replayDetailed(env, ledger, entries, links = new Map()) {
  const executed = [];
  const withdrawals = [];
  const withdrawalOf = []; // per entry: the withdrawal index it created, if any
  for (const e of entries) {
    if (!e.poster.startsWith(QLEDGER_DEPOSIT_POSTER_PREFIX) && isLinkPost(e.payload)) {
      const id = verifyLink({ ...env, poster: e.poster, payload: e.payload });
      if (id) links.set(id, e.poster);
      executed.push(false);
      withdrawalOf.push(undefined);
      continue;
    }
    const tx = e.poster.startsWith(QLEDGER_DEPOSIT_POSTER_PREFIX) ? undefined : decodeQledgerTx(e.payload);
    const isDeposit = e.poster.startsWith(QLEDGER_DEPOSIT_POSTER_PREFIX) && decodeQledgerDeposit(e.payload);
    const before = tx ? ledger.get(qledgerAccountId(tx.publicKey, tx.scheme)).nonce : undefined;
    const r = executeQledger(env, ledger, [e]);
    withdrawals.push(...r.withdrawals);
    withdrawalOf.push(r.withdrawals.length ? String(r.withdrawals[0].index) : undefined);
    if (tx) executed.push(ledger.get(qledgerAccountId(tx.publicKey, tx.scheme)).nonce !== before);
    else executed.push(Boolean(isDeposit));
  }
  return {
    executed, withdrawals, withdrawalOf, links,
    stateRoot: ledger.root(),
    withdrawalsRoot: qledgerWithdrawalsRoot(env.chainId, env.rollupId, withdrawals),
  };
}

export { QledgerLedger };
