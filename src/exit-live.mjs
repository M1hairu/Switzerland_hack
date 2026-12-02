// Relayer and sweeper steps against the DEPLOYED BergwachtExitVault (#261). The chain is an
// adapter, so the same code runs in tests (a fake) and live (viem, see scripts/fastexit-live.mjs).
// Idempotence lives in the vault (`fronted` flag, `owed`); these steps read it first so a restarted
// relayer sends nothing a second time and wastes no gas on a revert.

import { isFinal } from "./lifecycle.mjs";
import { collectExitQuorum, buildFrontArgs, exitIdOf } from "./exit-relayer.mjs";

/**
 * @param {object} p
 * @param {{ isFronted(id: string): Promise<boolean>, front(args: object): Promise<{ txHash: string }> }} p.chain
 * @param {Array<{ payload: Uint8Array }>} p.inbox  inbox entries (attestations are posts like any other)
 * @param {object} p.claim  { batchIndex, stateRoot, withdrawalIndex, amountUqor, exitAddress, deadline }
 * @param {{ status: string }} p.batch
 * @param {string} p.payout  0x
 * @param {string[]} p.quorum  vault.quorum()
 * @param {number} p.threshold  vault.threshold()
 */
export async function relayOnChain({ chain, inbox, claim, batch, payout, quorum, memberKeys, threshold, vault, chainId, rollupId }) {
  if (isFinal(batch.status)) return { action: "batch-final" };
  const id = await exitIdOf(claim.batchIndex, claim.stateRoot, claim.withdrawalIndex);
  if (await chain.isFronted(id)) return { action: "already-fronted", exitId: id };
  const collected = collectExitQuorum(inbox, { vault, claim, memberKeys, chainId, rollupId });
  if (collected.signers.length < threshold) return { action: "no-quorum", have: collected.signers.length, need: threshold };
  const args = buildFrontArgs(quorum, collected, payout);
  const { txHash } = await chain.front({ exit: args.exit, signers: args.signers, sigs: args.sigs });
  return { action: "fronted", exitId: id, txHash };
}

/**
 * Sweep the payout's exit address once it holds funds: the vault is repaid up to `owed`, the rest
 * goes to the payout. An empty exit address sends nothing.
 * @param {{ chain: { exitBalance(payout: string): Promise<bigint>, owed(payout: string): Promise<bigint>, sweep(payout: string): Promise<{ txHash: string }> }, payout: string }} p
 */
export async function sweepOnChain({ chain, payout }) {
  const bal = await chain.exitBalance(payout);
  if (bal === 0n) return { action: "nothing-to-sweep" };
  const owed = await chain.owed(payout);
  const repaidWei = bal < owed ? bal : owed;
  const { txHash } = await chain.sweep(payout);
  return { action: "swept", txHash, repaidWei, toPayoutWei: bal - repaidWei };
}

/**
 * What the unattended relayer does next, from what it can read. Fronting only while the batch is
 * pending; once final, the ordinary exit is open and a front would only cost the fee.
 */
export function nextStep({ inBatch, attested, fronted, withdrawn, swept, batchFinal }) {
  if (swept) return "done";
  if (!inBatch) return "wait-for-batch";
  if (batchFinal) return withdrawn ? "sweep" : "pay";
  if (!attested) return "attest";
  if (!fronted) return "front";
  return "wait-for-finality";
}
