// Bergwacht shared helpers: accounts, chain clients, local state, output.
// Testnet only. Keys live in ~/.config/bergwacht (or $BERGWACHT_DIR), mode 0600, never printed.

import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Bip39, Random } from "@cosmjs/crypto";
import {
  createRdkClient, signerFromEnv, pqcKeypairFromEnv, RestClient, decodeRdkTxError,
  qledgerKeypairFromSeed, kemKeypairFromSeed, bytesToHex, hexToBytes, QledgerLedger,
} from "@qorechain/rdk";

export const DIR = process.env.BERGWACHT_DIR ?? path.join(os.homedir(), ".config", "bergwacht");
export const CHAIN = "qorechain-diana";
export const EXPLORER = "https://explore.qore.network/tx/";
export const EXPLORER_SUFFIX = "?network=testnet";
export const explorerTx = (hash) => `${EXPLORER}${hash}${EXPLORER_SUFFIX}`;
export const rdk = createRdkClient({ network: "testnet" });
export const rest = new RestClient(rdk.network.endpoints.rest);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tty = (process.stdout.isTTY || Boolean(process.env.FORCE_COLOR)) && !process.env.NO_COLOR;
const paint = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const c = { b: paint(1), g: paint(32), r: paint(31), y: paint(33), d: paint(2), cy: paint(36) };
export const short = (h) => (h && h.length > 20 ? `${h.slice(0, 8)}…${h.slice(-8)}` : h);
export const qor = (u) => `${(Number(u) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 6 })} QOR`;

// ---------- accounts ----------
// Chain accounts (qor1…, hybrid secp256k1 + ML-DSA-87):
//   operator  creates the rollup, bonds, sequences batches
//   watcher   independent watchtower: replays, proves fraud, audits sealed instructions
//   auditor   compliance desk: may open every sealed payment instruction
//   ana, ben  rollup users: each owns one L2 account (ML-DSA-44) and an ML-KEM-1024 key
export const ROLES = ["operator", "watcher", "auditor", "ana", "ben"];
export const USERS = ["ana", "ben"];

const file = (role) => path.join(DIR, `${role}.json`);

export function ensureDir() {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
}

export function hasAccount(role) {
  return existsSync(file(role));
}

export function loadAccount(role) {
  if (!hasAccount(role)) throw new Error(`no ${role} account yet: run  bergwacht init`);
  const a = JSON.parse(readFileSync(file(role), "utf8"));
  if (!a.kemSeed) {
    // accounts created by older tooling: give them an ML-KEM-1024 seed once
    a.kemSeed = bytesToHex(Random.getBytes(64));
    writeFileSync(file(role), JSON.stringify(a, null, 2), { mode: 0o600 });
  }
  return a;
}

export async function createAccount(role) {
  ensureDir();
  if (hasAccount(role)) return loadAccount(role);
  const mnemonic = Bip39.encode(Random.getBytes(32)).toString();
  const [a] = await (await signerFromEnv({ QORE_MNEMONIC: mnemonic })).getAccounts();
  const acct = {
    network: CHAIN, role, address: a.address, mnemonic,
    // 64-byte ML-KEM-1024 seed (d || z): the decapsulation key for sealed instructions
    kemSeed: bytesToHex(Random.getBytes(64)),
  };
  // rollup users also get an L2 account (qledger-v1, ML-DSA-44)
  if (USERS.includes(role)) acct.l2Seed = bytesToHex(Random.getBytes(32));
  writeFileSync(file(role), JSON.stringify(acct, null, 2), { mode: 0o600 });
  return acct;
}

export function kemKeys(role) {
  return kemKeypairFromSeed(loadAccount(role).kemSeed);
}

/** Every ML-KEM-1024 key this role ever had: current first, then rotated-out ones (newest first). */
export function kemKeyring(role) {
  const a = loadAccount(role);
  return [a.kemSeed, ...(a.kemArchive ?? []).map((k) => k.seed)].map((seed) => kemKeypairFromSeed(seed));
}

/** Rotate a role's ML-KEM-1024 key locally; the old seed is archived (old instructions stay readable). */
export function rotateKemSeed(role) {
  const a = loadAccount(role);
  a.kemArchive = [{ seed: a.kemSeed, retiredAt: new Date().toISOString() }, ...(a.kemArchive ?? [])];
  a.kemSeed = bytesToHex(Random.getBytes(64));
  writeFileSync(file(role), JSON.stringify(a, null, 2), { mode: 0o600 });
  return a;
}

export function l2Keys(role) {
  const a = loadAccount(role);
  if (!a.l2Seed) throw new Error(`${role} has no L2 account`);
  return qledgerKeypairFromSeed(a.l2Seed);
}

/** Which user owns a 32-byte L2 account id (hex), if any. */
export function l2Owner(accountIdHex) {
  for (const u of USERS) {
    if (hasAccount(u) && bytesToHex(l2Keys(u).accountId) === accountIdHex.toLowerCase()) return u;
  }
  return undefined;
}

const clients = new Map();
/** An RDK tx client that signs every transaction hybrid: secp256k1 + ML-DSA-87. */
export async function connect(role) {
  if (clients.has(role)) return clients.get(role);
  const acct = loadAccount(role);
  const env = { QORE_MNEMONIC: acct.mnemonic };
  const signer = await signerFromEnv(env);
  const [a] = await signer.getAccounts();
  const pqc = await pqcKeypairFromEnv(rdk, a.address, env);
  const tx = await rdk.connectTx(signer, { gasPrice: "0.15uqor", pqcKeypair: pqc.keypair, includePqcPublicKey: pqc.includePqcPublicKey });
  clients.set(role, tx);
  return tx;
}

// ---------- tx output ----------
export function check(res, what) {
  if (res.code !== 0) {
    const d = decodeRdkTxError({ code: res.code, codespace: res.codespace ?? "", rawLog: res.rawLog });
    throw new Error(`${what} refused: ${d.message} | ${res.rawLog ?? ""}`);
  }
  console.log(`  ${c.g("ok")}  ${what}  ${c.d(`block ${res.height}  ${explorerTx(res.transactionHash)}`)}`);
  log({ kind: "tx", what: stripAnsi(what), height: res.height, hash: res.transactionHash });
  return res;
}

export async function waitBlocks(n) {
  const h0 = await rest.getLatestHeight();
  while ((await rest.getLatestHeight()) < h0 + n) await sleep(1500);
}

// ---------- local state ----------
// BERGWACHT_STATE=state-<id>.json keeps a second rollup's state (e.g. a shared host) side by side.
const STATE_FILE = () => path.join(DIR, process.env.BERGWACHT_STATE ?? "state.json");
export const state = existsSync(STATE_FILE()) ? JSON.parse(readFileSync(STATE_FILE(), "utf8")) : {};
export function save() {
  ensureDir();
  writeFileSync(STATE_FILE(), JSON.stringify(state, null, 2), { mode: 0o600 });
}

export function rollupId() {
  if (process.env.BERGWACHT_ROLLUP) return process.env.BERGWACHT_ROLLUP;
  if (!state.rollupId) throw new Error("no rollup yet: run  bergwacht create");
  return state.rollupId;
}

/** Ledger snapshot <-> JSON. */
export function ledgerFrom(accounts = []) {
  const l = new QledgerLedger();
  for (const a of accounts) l.set(hexToBytes(a.id), BigInt(a.balance), BigInt(a.nonce));
  return l;
}
export const ledgerToJson = (ledger) =>
  ledger.accounts().map((a) => ({ id: bytesToHex(a.id), balance: String(a.balance), nonce: String(a.nonce) }));

/** The last batch we submitted honestly and the chain has not rejected: the parent of the next batch. */
export function honestTip() {
  const honest = Object.entries(state.batches ?? {})
    .filter(([, b]) => b.honest && !b.rejected)
    .sort((a, b) => Number(b[0]) - Number(a[0]));
  return honest.length ? { index: Number(honest[0][0]), ...honest[0][1] } : null;
}

// ---------- event log (read by the dashboard) ----------
export const LOG_FILE = () => path.join(DIR, "events.jsonl");
export function log(ev) {
  try {
    ensureDir();
    appendFileSync(LOG_FILE(), JSON.stringify({ t: new Date().toISOString(), ...ev }) + "\n", { mode: 0o600 });
  } catch {
    /* logging never breaks a command */
  }
}

export function stripAnsi(s) {
  // eslint-disable-next-line no-control-regex
  return String(s).replace(/\x1b\[[0-9;]*m/g, "");
}

export { bytesToHex, hexToBytes };
