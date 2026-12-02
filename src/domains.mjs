// Distinct domain prefix for every signed payload and typed document in src/.
// Adding a payload means adding its prefix here in the same change.
// No two prefixes may be equal, and one must not be a prefix of another.

/** @type {{ name: string, prefix: string }[]} */
export const DOMAINS = [
  { name: "auditor-archive", prefix: "bergwacht-auditor-archive" },
  { name: "coverage-receipt", prefix: "bergwacht-coverage-receipt" },
  { name: "data-receipt", prefix: "bergwacht-data-receipt" },
  { name: "disclosure-ticket", prefix: "bergwacht-disclosure-ticket" },
  { name: "fraud-drill", prefix: "bergwacht-fraud-drill" },
  { name: "l2-rotate", prefix: "bergwacht-l2-rotate-v1" },
  { name: "l2-session", prefix: "bergwacht-l2-session-v1" },
  { name: "mismatch-alert", prefix: "bergwacht-mismatch-alert" },
  { name: "proof-bundle", prefix: "bergwacht-proof-bundle" },
  { name: "ticket-revoke", prefix: "bergwacht-ticket-revoke-v1" },
  { name: "verdict", prefix: "bergwacht-verdict-v1" },
  { name: "withdrawal-passport", prefix: "bergwacht-withdrawal-passport" },
  { name: "bonded-exit-advance", prefix: "bergwacht/bonded-exit/v1/advance" },
  { name: "exit-cancel", prefix: "bergwacht/exit-cancel/v1" },
  { name: "exit-packet", prefix: "bergwacht/exit-packet/v1" },
  { name: "instant-exit-attest", prefix: "bergwacht/instant-exit/v1/attest" },
  { name: "instant-exit", prefix: "bergwacht/instant-exit/v1/exit" },
  { name: "instant-exit-withdraw", prefix: "bergwacht/instant-exit/v1/withdraw" },
  { name: "link", prefix: "bergwacht/link/v1" },
  { name: "watch-coverage", prefix: "bergwacht/watch-coverage/v1" },
];
