// App tag for a shared rollup inbox.
//
// `bergwacht use <id>` reads every post on a host rollup, and another app's posts are not our
// payments. classify() keeps a post when the payload starts with the sealed magic (BWSI), the
// link magic (BWLK), or the poster is a deposit. ASCII "BWSI" later in the payload is not the
// tag. The audit caller uses this filter; replay still executes deposits.

import { QLEDGER_DEPOSIT_POSTER_PREFIX } from "@qorechain/rdk";
import { MAGIC } from "./sealed.mjs";
import { LINK_MAGIC } from "./replay.mjs";

function hasPrefix(payload, magic) {
  if (!(payload instanceof Uint8Array) || payload.length < magic.length) return false;
  for (let i = 0; i < magic.length; i++) if (payload[i] !== magic[i]) return false;
  return true;
}

/** @returns {"bergwacht" | "foreign"} */
export function classify(payload, poster) {
  if (typeof poster === "string" && poster.startsWith(QLEDGER_DEPOSIT_POSTER_PREFIX)) return "bergwacht";
  if (hasPrefix(payload, MAGIC) || hasPrefix(payload, LINK_MAGIC)) return "bergwacht";
  return "foreign";
}
