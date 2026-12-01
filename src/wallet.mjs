// A general hybrid-signing client for transactions with several messages
// (the atomic [sealed instruction, L2 transaction] pair) and for bank sends.
import { TxClient, ensurePqcRegistered } from "@qorechain/sdk";
import { GasPrice } from "@cosmjs/stargate";
import { signerFromEnv, pqcKeypairFromEnv, RDK_TYPES } from "@qorechain/rdk";
import { rdk, loadAccount } from "./lib.mjs";

const cache = new Map();

export async function wallet(role) {
  if (cache.has(role)) return cache.get(role);
  const acct = loadAccount(role);
  const env = { QORE_MNEMONIC: acct.mnemonic };
  const signer = await signerFromEnv(env);
  const [a] = await signer.getAccounts();
  const pqc = await pqcKeypairFromEnv(rdk, a.address, env);
  const tx = await TxClient.connect({
    rpcEndpoint: rdk.network.endpoints.rpc,
    signer,
    registryTypes: RDK_TYPES, // on top of the SDK registry (bank, pqc, all QoreChain modules)
    pqcKeypair: pqc?.keypair,
    rest: rdk.network.endpoints.rest,
    clientOptions: { gasPrice: GasPrice.fromString("0.15uqor") },
  });
  // QoreChain refuses classical-only transactions from an account without a PQC key:
  // register the ML-DSA-87 key first (idempotent; signs a proof of possession).
  const reg = await ensurePqcRegistered(tx, { pqcKeypair: pqc.keypair, ecdsaPubkey: a.pubkey, rest: rdk.network.endpoints.rest, fee: "auto" });
  if (!reg.alreadyRegistered) console.log(`  ok  ${role}: ML-DSA-87 key registered with proof of possession  ${reg.txHash ?? ""}`);
  cache.set(role, tx);
  return tx;
}
