// Exit relayer: collect inbox attestations → prepare BergwachtExitVault.front args.
// Double-front is refused by the vault (AlreadyFronted); we mirror that offline.

import { decodeAttestation, verifyExitClaim, EVM_CHAIN_ID_DIANA } from "./instant-exit.mjs";
import { computeExitAddress, feeWei } from "./exit-vault.mjs";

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

const vaultError = (code, detail) => Object.assign(new Error(detail ? `${code}: ${detail}` : code), { code });

/**
 * Offline mirror of BergwachtExitVault (#215): front / sweep / settle with the contract's checks
 * in the contract's order and its custom errors as `err.code`. Balances are plain bigints (wei);
 * the "chain paying the exit address" is `payExitAddress`. Not a substitute for the contract: it
 * lets the instant-exit cycle run end to end in tests, with no network.
 */
export class ExitVaultMirror {
  /**
   * @param {object} p
   * @param {string} p.address  vault 0x address
   * @param {string[]} p.members  quorum, in the contract's order
   * @param {Map<string,string>} p.memberKeys  member (hex, no 0x) → ML-DSA-87 public key hex (pqcKeyStatus)
   * @param {number} p.threshold
   * @param {number} p.feeBps
   * @param {bigint} [p.reserveWei]
   * @param {string} p.chainId  QoreChain chain id the vault serves
   * @param {string} p.rollupId
   * @param {string} p.initCodeHash  CREATE2 init-code hash of the exit address
   * @param {number} [p.evmChainId]
   */
  constructor({ address, members, memberKeys, threshold, feeBps, reserveWei = 0n, chainId, rollupId, initCodeHash, evmChainId = EVM_CHAIN_ID_DIANA }) {
    if (!threshold || threshold > members.length) throw vaultError("BadConfig", "threshold");
    this.target = { evmChainId, vault: `0x${norm(address)}`, chainId, rollupId };
    this.members = members.map(norm);
    this.memberKeys = memberKeys;
    this.threshold = threshold;
    this.feeBps = feeBps;
    this.initCodeHash = initCodeHash;
    this.balanceWei = BigInt(reserveWei);
    this.totalOwedWei = 0n;
    this.fronted = new Set();
    this.owed = new Map();
    this.exitBalances = new Map();
    this.paid = new Map();
  }

  deposit(wei) { this.balanceWei += BigInt(wei); }
  owedOf(payout) { return this.owed.get(norm(payout)) ?? 0n; }
  paidTo(payout) { return this.paid.get(norm(payout)) ?? 0n; }
  exitAddressOf(payout) { return computeExitAddress(this.target.vault, payout, this.initCodeHash); }

  /** verifyExit: deadline, payout, AlreadyFronted, threshold, ascending signers, every signature. */
  async verifyExit(exit, signers, sigs, now) {
    if (now > Number(exit.deadline)) throw vaultError("Expired");
    if (/^(0x)?0{40}$/i.test(String(exit.payout))) throw vaultError("BadConfig", "payout");
    const id = norm(await exitIdOf(exit.batchIndex, exit.stateRoot, exit.withdrawalIndex));
    if (this.fronted.has(id)) throw vaultError("AlreadyFronted");
    if (signers.length < this.threshold || sigs.length !== signers.length) throw vaultError("NotEnoughSigners");
    const claim = {
      batchIndex: exit.batchIndex, stateRoot: exit.stateRoot, withdrawalIndex: exit.withdrawalIndex,
      amountUqor: exit.amountUqor, exitAddress: norm(await this.exitAddressOf(exit.payout)), deadline: exit.deadline,
    };
    for (let k = 0; k < signers.length; k++) {
      const i = Number(signers[k]);
      if (k > 0 && BigInt(signers[k]) <= BigInt(signers[k - 1])) throw vaultError("SignersNotAscending");
      const member = this.members[i];
      const pk = member && this.memberKeys.get(member);
      if (!pk) throw vaultError("KeyNotUsable", member ?? `#${i}`);
      if (!verifyExitClaim(this.target, pk, { claim, signature: sigs[k] })) throw vaultError("BadSignature", String(i));
    }
    return id;
  }

  /** front: pay amount − fee now; the vault is owed the full amount by the payout's exit address. */
  async front(exit, signers, sigs, now) {
    const id = await this.verifyExit(exit, signers, sigs, now);
    const { amount, fee, pay } = feeWei(exit.amountUqor, this.feeBps);
    if (this.balanceWei < pay) throw vaultError("NotEnoughLiquidity", `${this.balanceWei} < ${pay}`);
    this.fronted.add(id);
    const p = norm(exit.payout);
    this.owed.set(p, this.owedOf(p) + amount);
    this.totalOwedWei += amount;
    this.balanceWei -= pay;
    this.paid.set(p, this.paidTo(p) + pay);
    return { exitId: `0x${id}`, paidWei: pay, feeWei: fee };
  }

  /** The rollup's withdrawal (after finality) lands on the payout's CREATE2 exit address. */
  payExitAddress(payout, wei) {
    const p = norm(payout);
    this.exitBalances.set(p, (this.exitBalances.get(p) ?? 0n) + BigInt(wei));
  }

  /** sweep → exit address repays what the vault is owed (settle), forwards the rest to the payout. */
  async sweep(payout) {
    const p = norm(payout);
    const bal = this.exitBalances.get(p) ?? 0n;
    const o = this.owedOf(p);
    const repay = bal < o ? bal : o;
    if (repay > 0n) {
      this.owed.set(p, o - repay);
      this.totalOwedWei -= repay;
      this.balanceWei += repay;
    }
    const rest = bal - repay;
    if (rest > 0n) this.paid.set(p, this.paidTo(p) + rest);
    this.exitBalances.set(p, 0n);
    return { repaidWei: repay, toPayoutWei: rest };
  }
}
