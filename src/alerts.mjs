// Inbox health alerts derived from pairing + coverage (no keys required).
// Surfaces bare payments, unbound seals, and coverage gaps for dashboard / CLI.

/**
 * @param {{ pairs: any[], unbound: any[], bareTxs: any[] }} pairing
 * @param {{ seq: number }[]} [entries]
 * @returns {{ level: "ok"|"warn"|"bad", code: string, message: string, seq?: number }[]}
 */
export function inboxAlerts(pairing, entries = []) {
  const alerts = [];
  for (const u of pairing.unbound ?? []) {
    alerts.push({
      level: "bad",
      code: "unbound-seal",
      message: `sealed instruction unbound: ${u.reason}`,
      seq: entries[u.i]?.seq,
      index: u.i,
    });
  }
  for (const b of pairing.bareTxs ?? []) {
    alerts.push({
      level: "warn",
      code: "bare-payment",
      message: "L2 payment has no sealed instruction",
      seq: entries[b.i]?.seq,
      index: b.i,
    });
  }
  const sealed = pairing.pairs?.length ?? 0;
  const bare = pairing.bareTxs?.length ?? 0;
  const unbound = pairing.unbound?.length ?? 0;
  if (sealed + bare + unbound === 0) {
    alerts.push({ level: "ok", code: "empty", message: "no payments in range yet" });
  } else if (bare === 0 && unbound === 0) {
    alerts.push({ level: "ok", code: "full-coverage", message: `all ${sealed} payments sealed and bound` });
  } else {
    alerts.push({
      level: unbound ? "bad" : "warn",
      code: "coverage-gap",
      message: `coverage ${sealed} sealed / ${bare} bare / ${unbound} unbound`,
    });
  }
  return alerts;
}

/** Worst level in a list. */
export function alertLevel(alerts) {
  if (alerts.some((a) => a.level === "bad")) return "bad";
  if (alerts.some((a) => a.level === "warn")) return "warn";
  return "ok";
}
