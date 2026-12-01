import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  qledgerKeypairFromSeed, kemKeypairFromSeed, signQledgerTx, encodeQledgerTx, bytesToHex,
} from "@qorechain/rdk";
import {
  sealExitPacket, openExitPacket, makeExitCancel, checkExitCancel, checkExitPacketHeader,
} from "../src/exit-packet.mjs";
import { createChallengeClock } from "../src/challenge-clock.mjs";

const chainId = "qorechain-diana";
const rollupId = "bergwacht-exit-pkt";
const user = qledgerKeypairFromSeed(randomBytes(32));
const towerKem = kemKeypairFromSeed(randomBytes(64));
const tower = "qor1watchertowerplaceholderxx";
const txBytes = encodeQledgerTx(signQledgerTx({
  chainId, rollupId, ...user, nonce: 0, recipient: "qor1payoutxxxxxxxxxxxxxxxxxxxxxx", amount: 500_000,
}));

test("exit packet: hold before release, ready after, stale on nonce drift", () => {
  const packet = sealExitPacket({
    chainId, rollupId, txBytes, signer: user, tower, towerKem: towerKem.publicKey, releaseHeight: 100, seq: 1,
  });
  checkExitPacketHeader(packet, { chainId, rollupId, tower, towerKem: towerKem.publicKey });
  const early = openExitPacket(packet, {
    chainId, rollupId, tower, towerKem: towerKem.publicKey, towerSk: towerKem.secretKey, height: 50, ledgerNonce: 0,
  });
  assert.equal(early.status, "hold");
  const ok = openExitPacket(packet, {
    chainId, rollupId, tower, towerKem: towerKem.publicKey, towerSk: towerKem.secretKey, height: 100, ledgerNonce: 0,
  });
  assert.equal(ok.status, "ready");
  assert.ok(ok.txBytes?.length);
  const stale = openExitPacket(packet, {
    chainId, rollupId, tower, towerKem: towerKem.publicKey, towerSk: towerKem.secretKey, height: 100, ledgerNonce: 1,
  });
  assert.equal(stale.status, "stale");
});

test("exit cancel verifies", () => {
  const cancel = makeExitCancel({ chainId, rollupId, signer: user, seq: 1 });
  const b = checkExitCancel(cancel, { chainId, rollupId });
  assert.equal(b.seq, "1");
  assert.throws(() => checkExitCancel(cancel, { chainId, rollupId: "other" }));
});

test("challenge clock records detect→broadcast→include", () => {
  let t = 1000;
  const clock = createChallengeClock({ now: () => t });
  clock.detected("b1");
  t = 1050;
  clock.broadcast("b1");
  t = 1200;
  clock.included("b1");
  const s = clock.summary();
  assert.equal(s.medianMsToInclude, 200);
  assert.equal(clock.rows.get("b1").msDetectToBroadcast, 50);
});
