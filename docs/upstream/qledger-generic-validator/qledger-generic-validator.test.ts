import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  QledgerLedger,
  bytesToHex,
  executeQledger,
  hexToBytes,
  transitionRootValidator,
  withdrawalsRootMatches,
} from "../src/index";
import { createRdkClient } from "../src/index";

// Finalized batches 0 and 1 of rollup bergwacht-1 on qorechain-diana (public REST + the txs that
// posted the inbox entries). The chain accepted both.
const fx = JSON.parse(
  readFileSync(fileURLToPath(new URL("./fixtures/bergwacht-1-batches-0-1.json", import.meta.url)), "utf8"),
);
const env = { chainId: fx.chainId, rollupId: fx.rollupId };
const entriesOf = (x: any) =>
  x.entries.map((e: any) => ({ height: BigInt(e.height), poster: e.poster, payload: hexToBytes(e.payload) }));

describe("qledger-v1 batch: executeQledger vs the generic transition-root validator", () => {
  it("executeQledger reproduces the chain's roots", () => {
    const ledger = new QledgerLedger();
    for (const x of fx.batches) {
      const r = executeQledger(env, ledger, entriesOf(x));
      expect(bytesToHex(r.stateRoot)).toBe(x.batch.stateRoot);
      expect(withdrawalsRootMatches(x.batch.withdrawalsRoot, r.withdrawalsRoot, Boolean(x.batch.withdrawalsRootReduced))).toBe(true);
    }
  });

  it("transitionRootValidator accepts the same finalized batches", async () => {
    const client = createRdkClient({ network: "testnet", endpoints: { rest: "https://r" }, fetch: (async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "{}" })) as never });
    const validate = transitionRootValidator(client, fx.rollupId);
    for (const x of fx.batches) expect(await validate(x.batch)).toBe(true);
  });
});
