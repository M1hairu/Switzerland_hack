#!/usr/bin/env node
// Live fraud drill checklist. Refuses to run without keys; prints exact commands when ready.
//   node scripts/drill/fraud-live.mjs

import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { hasAccount, DIR, c, state } from "../../src/lib.mjs";

const need = ["operator", "watcher", "auditor", "ana", "ben"];
const missing = need.filter((r) => !hasAccount(r));
const shared = Boolean(state.shared);

console.log(c.b("Bergwacht live fraud drill"));
console.log(`  keys dir: ${DIR}`);
console.log(`  rollup state: ${state.rollupId ?? "(none)"}${shared ? " (shared — cheat blocked)" : ""}`);

if (missing.length) {
  console.log(c.r(`\nBLOCKED  missing accounts: ${missing.join(", ")}`));
  console.log(`
From the machine that ran the setoff-1 demo, copy:

  ${path.join(os.homedir(), ".config/bergwacht")}/{operator,watcher,auditor,ana,ben}.json

into this host's ${DIR}/  (mode 0600), OR restore mnemonics and recreate those files.

Old operator on diana still holds ~10 005 QOR — enough for fees/bond if stake already locked,
but createRollup needs ~11 000 fresh. After restore:

  bergwacht balances
  bergwacht use own          # if creating our rollup
  bergwacht create bergwacht-$(date +%s | tail -c 6)
  # fund ~1 000 QOR more via https://dashboard.qorechain.io/faucet if create fails on stake

Then in two terminals:

  bergwacht watch
  bergwacht pay ana ben 0.1 --ref DRILL-1 --memo fraud-drill
  bergwacht cheat            # or: bergwacht cheat --lie withdrawalsRoot
  # watch should challengeBatch → ONCHAIN challenge row
  bergwacht evidence
`);
  process.exit(2);
}

if (shared || !state.rollupId) {
  console.log(c.y("\nREADY keys, but need an OWN rollup (not shared host):"));
  console.log(`
  bergwacht use own
  bergwacht create bergwacht-drill
  bergwacht fund
  bergwacht keys
  bergwacht deposit ana 2
  bergwacht deposit ben 1
`);
  process.exit(3);
}

console.log(c.g("\nREADY  keys + own rollup. Run:"));
console.log(`
  # terminal A
  bergwacht watch

  # terminal B
  bergwacht pay ana ben 0.05 --ref DRILL-$(date +%s)
  bergwacht cheat --lie stateRoot
  bergwacht status
  bergwacht evidence
`);
process.exit(0);
