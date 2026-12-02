// NFKC for Travel Rule name fields (#75). Composed and decomposed names seal as the same bytes.
import { checkTravelRule } from "./compliance.mjs";

const NAME_FIELDS = ["f", "g", "n"];

/**
 * Copy of a compact Travel Rule party (`checkTravelRule` shape) with name fields in NFKC.
 * Letters are kept (a compatibility ligature expands to its letters). A C0 control that
 * normalization leaves in a name is rejected by `checkTravelRule`.
 * @param {object} party  natural { f, g?, c?, a } or legal { n, l?, c?, a }
 */
export function normalizeParty(party) {
  const out = { ...party };
  for (const key of NAME_FIELDS) {
    if (typeof out[key] === "string") out[key] = out[key].normalize("NFKC");
  }
  const errs = checkTravelRule({ o: out, b: { f: "Ok", a: "ok" } });
  const control = errs.find((e) => e.includes("control characters"));
  if (control) throw new Error(control);
  return out;
}
