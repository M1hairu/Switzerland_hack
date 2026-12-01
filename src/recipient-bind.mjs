// Pre-seal recipient gate: refuse encryption unless each ML-KEM key matches the on-chain registry.
// Closes swapped-auditor / rogue-directory before the memo leaves the machine.

import { kemKeyFingerprint, bytesToHex } from "@qorechain/rdk";

function keyHex(k) {
  if (!k) return "";
  if (typeof k === "string") return k.replace(/^0x/, "").toLowerCase();
  return bytesToHex(k).toLowerCase();
}

/**
 * @param {object} rest  RestClient with getKemKey(address)
 * @param {{ member: string, encapsulationKey: Uint8Array }[]} recipients
 */
export async function verifyRecipientsOnChain(rest, recipients) {
  const failures = [];
  const fingerprints = [];
  for (const r of recipients) {
    const member = r.member;
    const local = r.encapsulationKey;
    if (!member || !local?.length) {
      failures.push({ member: member ?? "?", reason: "missing member or encapsulationKey" });
      continue;
    }
    let on;
    try { on = await rest.getKemKey(member); }
    catch (e) {
      failures.push({ member, reason: `registry read failed: ${String(e.message ?? e).slice(0, 80)}` });
      continue;
    }
    if (!on?.publicKey) {
      failures.push({ member, reason: "no ML-KEM key registered on chain" });
      continue;
    }
    if (keyHex(on.publicKey) !== keyHex(local)) {
      failures.push({ member, reason: "encapsulationKey does not match on-chain KEM registry" });
      continue;
    }
    fingerprints.push(bytesToHex(kemKeyFingerprint(local)).slice(0, 16));
  }
  if (failures.length) return { ok: false, failures };
  return { ok: true, fingerprints };
}

/** Throw with a short CLI-friendly message when binding fails. */
export async function assertRecipientsBound(rest, recipients) {
  const r = await verifyRecipientsOnChain(rest, recipients);
  if (!r.ok) {
    const lines = r.failures.map((f) => `${f.member}: ${f.reason}`).join("; ");
    throw new Error(`recipient binding refused: ${lines}`);
  }
  return r;
}
