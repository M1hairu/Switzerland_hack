// The EVM side: BergwachtSettlement on QoreChain's EVM lane.
//
// EVM transactions on QoreChain are ECDSA-only, so the chain admits them only inside an
// "EVM window" that the account opens with a native transaction signed hybrid
// (secp256k1 + ML-DSA-87). We use a scoped window: a few transactions, a value cap, and — for
// calls — only our contract as a target, so a leaked ECDSA key can do almost nothing.
//
// The EVM account is a "unified" account (one secp256k1 key → qor1… and 0x… addresses, derived
// on the Ethereum path) with its own ML-DSA-87 key registered with proof of possession.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StargateClient } from "@cosmjs/stargate";
import {
  deriveUnifiedAccount, EthNativeSigner, buildRegisterPqcKeyMsg, signProofOfPossession, fetchPqcStatus,
  openEvmWindowMsg, fetchEvmWindow, generateMnemonic,
} from "@qorechain/sdk";
import { createPublicClient, createWalletClient, http, defineChain } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { CHAIN, DIR, rdk, ensureDir } from "./lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ARTIFACT = () => JSON.parse(readFileSync(path.join(ROOT, "contracts", "out", "BergwachtSettlement.json"), "utf8"));
export const ARTIFACT_EXIT = () => JSON.parse(readFileSync(path.join(ROOT, "contracts", "out", "BergwachtExitVault.json"), "utf8"));
const FILE = path.join(DIR, "settler.json");
const REST = rdk.network.endpoints.rest;
const RPC = rdk.network.endpoints.rpc;

export const qoreEvm = defineChain({
  id: 9800, name: "QoreChain testnet", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 },
  rpcUrls: { default: { http: [rdk.network.endpoints.evmRpc] } },
});
export const publicClient = createPublicClient({ chain: qoreEvm, transport: http() });

/** The EVM settler account (created on first use; mnemonic in ~/.config/bergwacht/settler.json, 0600). */
export async function settler() {
  ensureDir();
  if (!existsSync(FILE)) writeFileSync(FILE, JSON.stringify({ role: "settler", network: CHAIN, mnemonic: generateMnemonic() }, null, 2), { mode: 0o600 });
  const j = JSON.parse(readFileSync(FILE, "utf8"));
  const u = await deriveUnifiedAccount(j.mnemonic, 0);
  return { ...u, contract: j.contract, exitVault: j.exitVault, file: j };
}

export function saveSettler(patch) {
  const j = JSON.parse(readFileSync(FILE, "utf8"));
  writeFileSync(FILE, JSON.stringify({ ...j, ...patch }, null, 2), { mode: 0o600 });
}

async function nativeSeq(address) {
  const res = await fetch(`${REST}/cosmos/auth/v1beta1/accounts/${address}`);
  if (res.status === 404) throw new Error(`${address} does not exist on chain yet: fund it first`);
  const body = await res.json();
  const acc = body.account?.base_account ?? body.account ?? {};
  return { accountNumber: BigInt(acc.account_number ?? "0"), sequence: BigInt(acc.sequence ?? "0") };
}

const NATIVE_FEE = { amount: [{ denom: "uqor", amount: "150000" }], gas: "1000000" };

async function broadcastNative(acc, mode, messages) {
  const { accountNumber, sequence } = await nativeSeq(acc.cosmos);
  const signer = new EthNativeSigner(acc, { signMode: mode, rest: REST });
  const transport = await StargateClient.connect(RPC);
  try {
    const res = await signer.signAndBroadcast(transport, { chainId: CHAIN, accountNumber, sequence, fee: NATIVE_FEE, messages });
    if (res.code !== 0) throw new Error(`refused: code ${res.code} ${res.rawLog ?? ""}`);
    return res.transactionHash;
  } finally {
    transport.disconnect();
  }
}

/** Register the settler's ML-DSA-87 key with proof of possession (idempotent). */
export async function registerPqc(acc) {
  const st = await fetchPqcStatus({ rest: REST, address: acc.cosmos });
  if (st.registered) return null;
  const proofOfPossession = signProofOfPossession({ chainId: CHAIN, account: acc.cosmos, keypair: acc.pqc });
  return broadcastNative(acc, "classical", [buildRegisterPqcKeyMsg(acc.cosmos, { pqcKeypair: acc.pqc, proofOfPossession })]);
}

/** Open an EVM window with a hybrid-signed native tx. `allowedTargets` scopes it to our contract. */
export async function openWindow(acc, { blocks = 600, maxTxs = 3, maxValueUqor = 3_000_000, allowedTargets } = {}) {
  const msg = openEvmWindowMsg({ sender: acc.cosmos, blocks, maxTxs, maxValue: String(maxValueUqor), ...(allowedTargets ? { allowedTargets } : {}) });
  return broadcastNative(acc, "hybrid", [msg]);
}

export const windowStatus = (acc) => fetchEvmWindow({ rest: REST, address: acc.cosmos });

export function walletFor(acc) {
  return createWalletClient({ account: privateKeyToAccount(acc.privateKey), chain: qoreEvm, transport: http() });
}
