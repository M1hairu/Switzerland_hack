// Exit relayer: collect inbox attestations → prepare BergwachtExitVault.front args.
// Double-front is refused by the vault (AlreadyFronted); we mirror that offline.

import { decodeAttestation, verifyExitClaim, EVM_CHAIN_ID_DIANA } from "./instant-exit.mjs";

const norm = (h) => String(h).toLowerCase().replace(/^0x/, "");

/**
 * Scan inbox payloads for attestations of one exit claim.
 * @param {Array<{ payload: Uint8Array }|Uint8Array>} entries
 * @param {{ vault: string, claim: object, memberKeys?: Map<string,string>, chainId: string, rollupId: string }} opts
 */
export function collectExitQuorum(entries, { vault, claim, memberKeys = new Map(), chainId, rollupId } = {}) {
  const wantVault = norm(vault);
  const want = {
    batchIndex: Number(claim.batchIndex),
    stateRoot: norm(claim.stateRoot),
    withdrawalIndex: Number(claim.withdrawalIndex),
    amountUqor: BigInt(claim.amountUqor),
    exitAddress: norm(claim.exitAddress),
    deadline: Number(claim.deadline),
  };
  /** @type {Map<string, { member: string, signature: Uint8Array, publicKeyHex?: string }>} */
  const byMember = new Map();
  for (const e of entries) {
    const payload = e?.payload ?? e;
    const att = decodeAttestation(payload);
    if (!att || norm(att.vault) !== wantVault) continue;
    for (const signed of att.claims) {
      const c = signed.claim;
      if (Number(c.batchIndex) !== want.batchIndex) continue;
      if (norm(c.stateRoot) !== want.stateRoot) continue;
      if (Number(c.withdrawalIndex) !== want.withdrawalIndex) continue;
      if (BigInt(c.amountUqor) !== want.amountUqor) continue;
      if (norm(c.exitAddress) !== want.exitAddress) continue;
      if (Number(c.deadline) !== want.deadline) continue;
      const pk = memberKeys.get(norm(att.member));
      if (pk) {
        const target = {
          evmChainId: EVM_CHAIN_ID_DIANA,
          vault: `0x${wantVault}`,
          chainId: chainId ?? claim.chainId,
          rollupId: rollupId ?? claim.rollupId,
        };
        if (!verifyExitClaim(target, pk, signed)) continue;
      }
      byMember.set(norm(att.member), { member: norm(att.member), signature: signed.signature, publicKeyHex: pk });
    }
  }
  return {
    vault: `0x${wantVault}`,
    claim: want,
    signers: [...byMember.values()].sort((a, b) => (a.member < b.member ? -1 : 1)),
  };
}

/** Map quorum members (0x) to ascending signer indices for vault.front. */
export function signerIndices(quorumMembers, signedMembers) {
  const idx = [];
  const sigs = [];
  const q = quorumMembers.map(norm);
  for (const m of signedMembers) {
    const i = q.indexOf(norm(m.member));
    if (i < 0) throw new Error(`signer ${m.member} not in vault quorum`);
    idx.push(BigInt(i));
    sigs.push(m.signature);
  }
  const order = idx.map((v, i) => ({ v, i })).sort((a, b) => (a.v < b.v ? -1 : Number(a.v > b.v)));
  return {
    signers: order.map((o) => o.v),
    sigs: order.map((o) => sigs[o.i]),
  };
}

/**
 * Build Exit struct + signer args for viem `front`.
 * @param {string[]} quorumMembers  vault.quorum() addresses
 * @param {ReturnType<typeof collectExitQuorum>} collected
 * @param {string} payout  0x payout (CREATE2 salt)
 */
export function buildFrontArgs(quorumMembers, collected, payout) {
  if (!collected.signers.length) throw new Error("no quorum signatures for this exit");
  const { signers, sigs } = signerIndices(quorumMembers, collected.signers);
  return {
    exit: {
      batchIndex: BigInt(collected.claim.batchIndex),
      stateRoot: `0x${norm(collected.claim.stateRoot)}`,
      withdrawalIndex: BigInt(collected.claim.withdrawalIndex),
      amountUqor: BigInt(collected.claim.amountUqor),
      payout: `0x${norm(payout)}`,
      deadline: BigInt(collected.claim.deadline),
    },
    signers,
    sigs,
  };
}

/** Offline mirror of vault AlreadyFronted. */
export function assertNotAlreadyFronted(frontedIds, exitIdHex) {
  const id = norm(exitIdHex);
  if (frontedIds.has(id)) {
    const err = new Error("AlreadyFronted");
    err.code = "AlreadyFronted";
    throw err;
  }
  frontedIds.add(id);
  return true;
}

/** keccak256(abi.encode(uint64,bytes32,uint64)) — same as BergwachtExitVault.exitId. */
export async function exitIdOf(batchIndex, stateRoot, withdrawalIndex) {
  const { keccak256, encodeAbiParameters, parseAbiParameters } = await import("viem");
  return keccak256(encodeAbiParameters(
    parseAbiParameters("uint64, bytes32, uint64"),
    [BigInt(batchIndex), `0x${norm(stateRoot)}`, BigInt(withdrawalIndex)],
  ));
}
