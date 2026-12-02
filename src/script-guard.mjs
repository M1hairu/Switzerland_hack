// Single-script creditor references (#76).
//
// ISO 11649's alphabet is A–Z and 0–9. Spaces are removed, then a leading "RF"
// and its two check digits are stripped (any case). The body that remains must
// be one or more ASCII letters or digits. An empty body is false. Cyrillic,
// Greek, and every other non-ASCII character fail. This is stricter than
// Unicode confusable tables on purpose: a homoglyph is simply not in the alphabet.

const RF_AND_CHECK = /^RF[0-9]{2}/i;

/** True when the reference body is only ASCII letters and digits. */
export function singleScript(ref) {
  const compact = String(ref ?? "").replace(/ /g, "");
  const body = RF_AND_CHECK.test(compact) ? compact.slice(4) : compact;
  if (body.length === 0) return false;
  for (let i = 0; i < body.length; i++) {
    const c = body.charCodeAt(i);
    const digit = c >= 48 && c <= 57;
    const upper = c >= 65 && c <= 90;
    const lower = c >= 97 && c <= 122;
    if (!digit && !upper && !lower) return false;
  }
  return true;
}
