import { pqcSign } from "@qorechain/sdk";
import {
  bytesToHex, encodeAbiParameters, encodeDeployData, getCreate2Address, hexToBytes, keccak256,
  parseAbiParameters, stringToHex,
} from "viem";
import pocket from "../contracts/out/BergwachtBondedExitAddress.json" with { type: "json" };
import { recipientHex, EVM_CHAIN_ID_DIANA } from "./instant-exit.mjs";
import { replayDetailed } from "./replay.mjs";

const domain = keccak256(stringToHex("bergwacht/bonded-exit/v1/advance"));
const idFields = parseAbiParameters("address, bytes32, uint64");
const messageFields = parseAbiParameters("bytes32, uint256, address, string, bytes32, uint64");

export function bondedExitRoute(vault, rollupId, { payout, requestId, amountUqor, deadline }) {
  const id = keccak256(encodeAbiParameters(idFields, [payout, requestId, amountUqor]));
  const initCode = encodeDeployData({ abi: pocket.abi, bytecode: pocket.bytecode, args: [vault] });
  const repaymentAddress = getCreate2Address({ from: vault, salt: id, bytecode: initCode });
  const message = encodeAbiParameters(messageFields, [domain, BigInt(EVM_CHAIN_ID_DIANA), vault, rollupId, id, deadline]);
  return { id, repaymentAddress, message };
}

/**
 * Each watcher supplies its own verified checkpoint and canonical Diana inbox entries in chain order.
 * Only sign when the selected post actually creates the withdrawal to the exact repayment address.
 */
export function attestBondedExit({ vault, env, exit, parent, entries, withdrawalSeq, secretKey }) {
  if (env.chainId !== "qorechain-diana") throw new Error("bonded exits require Diana");
  const { repaymentAddress, message } = bondedExitRoute(vault, env.rollupId, exit);
  const position = entries.findIndex(({ seq }) => seq === withdrawalSeq);
  const replay = replayDetailed(env, parent.clone(), entries);
  const index = replay.withdrawalOf[position];
  const withdrawal = index === undefined ? undefined : replay.withdrawals.find(({ index: i }) => String(i) === index);
  if (!withdrawal) throw new Error("withdrawal did not execute");
  if (recipientHex(withdrawal.recipient) !== repaymentAddress.slice(2).toLowerCase()
      || BigInt(withdrawal.amount) !== BigInt(exit.amountUqor)) {
    throw new Error("replayed withdrawal does not match the exit");
  }
  return bytesToHex(pqcSign(secretKey, hexToBytes(message)));
}
