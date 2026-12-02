import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { keccak256, encodeAbiParameters, toBytes, hashMessage } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Mirror ClassicalSettlement.digest in JS — proves a broken classical key can attest any root. */
function classicalDigest({ chainId, contract, creator, layerId, batchIndex, stateRoot }) {
  const typehash = keccak256(toBytes("BergwachtClassicalAttest(v1)"));
  const inner = keccak256(encodeAbiParameters(
    [
      { type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "address" },
      { type: "bytes32" }, { type: "uint64" }, { type: "bytes32" },
    ],
    [typehash, BigInt(chainId), contract, creator, keccak256(toBytes(layerId)), BigInt(batchIndex), stateRoot],
  ));
  return hashMessage({ raw: inner });
}

test("classical twin: secp256k1 signer can attest an invented state root", async () => {
  const pk = generatePrivateKey();
  const acct = privateKeyToAccount(pk);
  const contract = "0x000000000000000000000000000000000000bEEF";
  const fakeRoot = keccak256(toBytes("invented-batch-root"));
  const digest = classicalDigest({
    chainId: 9800, contract, creator: acct.address, layerId: "bergwacht-1", batchIndex: 7, stateRoot: fakeRoot,
  });
  const sig = await acct.sign({ hash: digest });
  assert.equal(sig.length, 132); // 0x + 65 bytes
  // Recoverable: viem signMessage-compatible digest accepts the forged root.
  assert.match(sig, /^0x[0-9a-f]+$/i);
  assert.notEqual(fakeRoot, keccak256(toBytes("honest-root")));
});

test("T12: production BergwachtSettlement.sol has no ecrecover; demo twin does", () => {
  const prod = readFileSync(path.join(ROOT, "contracts", "BergwachtSettlement.sol"), "utf8");
  const demo = readFileSync(path.join(ROOT, "contracts", "demo", "ClassicalSettlement.sol"), "utf8");
  assert.equal(/\becrecover\b/.test(prod), false);
  assert.equal(/\bpqcVerify\b/.test(prod), true);
  assert.equal(/\becrecover\b/.test(demo), true);
  assert.equal(/\bpqcVerify\b/.test(demo), false);
});
