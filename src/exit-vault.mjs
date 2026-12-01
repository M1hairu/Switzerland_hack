// Helpers for BergwachtExitVault: CREATE2 exit address + domain constants (offline).

export const EXIT_DOMAIN = "bergwacht/instant-exit/v1/exit";
export const WITHDRAW_DOMAIN = "bergwacht/instant-exit/v1/withdraw";
export const WEI_PER_UQOR = 10n ** 12n;

/** CREATE2 exit address — same formula as BergwachtExitVault.exitAddressOf. */
export async function computeExitAddress(vault, payout, initCodeHash) {
  const { keccak256, encodePacked, getAddress, pad } = await import("viem");
  const salt = pad(payout, { size: 32 });
  const h = keccak256(encodePacked(["bytes1", "address", "bytes32", "bytes32"], ["0xff", getAddress(vault), salt, initCodeHash]));
  return getAddress(`0x${h.slice(-40)}`);
}

export function feeWei(amountUqor, feeBps) {
  const amount = BigInt(amountUqor) * WEI_PER_UQOR;
  const fee = (amount * BigInt(feeBps)) / 10_000n;
  return { amount, fee, pay: amount - fee };
}
