// A general hybrid-signing client for transactions with several messages
// (the atomic [sealed instruction, L2 transaction] pair) and for bank sends.
import { TxClient } from "@qorechain/sdk";
import { GasPrice } from "@cosmjs/stargate";
import { signerFromEnv, pqcKeypairFromEnv, createRdkRegistry } from "@qorechain/rdk";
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
    registry: createRdkRegistry(),
    pqcKeypair: pqc?.keypair,
    rest: rdk.network.endpoints.rest,
    clientOptions: { gasPrice: GasPrice.fromString("0.15uqor") },
  });
  cache.set(role, tx);
  return tx;
}
