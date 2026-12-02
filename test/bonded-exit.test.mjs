import { test } from "node:test";
import assert from "node:assert/strict";
import {
  QLEDGER_DEPOSIT_POSTER_PREFIX, encodeQledgerDeposit, encodeQledgerTx,
  hexToBech32, qledgerKeypairFromSeed, signQledgerTx,
} from "@qorechain/rdk";
import { generatePqcKeypair, pqcVerify } from "@qorechain/sdk";
import { hexToBytes } from "viem";
import { bondedExitRoute, attestBondedExit } from "../src/bonded-exit.mjs";
import { QledgerLedger } from "../src/replay.mjs";

const env = { chainId: "qorechain-diana", rollupId: "bergwacht-1" };
const vault = "0x0000000000000000000000000000000000000042";
const exit = {
  payout: "0x0000000000000000000000000000000000000043",
  requestId: "0x" + "01".repeat(32),
  amountUqor: 20n,
  deadline: 1_900_000_000n,
};
const route = bondedExitRoute(vault, env.rollupId, exit);
const payer = qledgerKeypairFromSeed(new Uint8Array(32).fill(17));
const tower = generatePqcKeypair();

function fixture(amount) {
  return {
    vault, env, exit, parent: new QledgerLedger(), withdrawalSeq: 2, secretKey: tower.secretKey,
    entries: [
      { seq: 1, poster: QLEDGER_DEPOSIT_POSTER_PREFIX + "payer", payload: encodeQledgerDeposit(payer.accountId, 100n) },
      {
        seq: 2, poster: "payer",
        payload: encodeQledgerTx(signQledgerTx({
          ...env, ...payer, nonce: 0, recipient: hexToBech32(route.repaymentAddress.slice(2), "qor"), amount,
        })),
      },
    ],
  };
}

test("a watcher signs the vault message for the exact withdrawal it replays", () => {
  const sig = attestBondedExit(fixture(20n));
  assert.equal(pqcVerify(tower.publicKey, hexToBytes(route.message), hexToBytes(sig)), true);
  const next = bondedExitRoute(vault, env.rollupId, { ...exit, requestId: "0x" + "02".repeat(32) });
  assert.notEqual(next.repaymentAddress, route.repaymentAddress);
  assert.equal(pqcVerify(tower.publicKey, hexToBytes(next.message), hexToBytes(sig)), false);
});

test("a watcher refuses an executed withdrawal with the wrong amount", () => {
  assert.throws(() => attestBondedExit(fixture(19n)), /does not match the exit/);
});

test("a watcher refuses a withdrawal that did not execute", () => {
  assert.throws(() => attestBondedExit(fixture(101n)), /did not execute/);
});
