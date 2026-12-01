// Recover a posted payload by its on-chain data_hash when the top-level MsgPostRollupData
// path misses it (wrapped messages, nested protobuf, odd encodings).
//
// Walks every base64-looking string in the tx JSON and every length-delimited protobuf field
// inside those blobs; keeps the candidate whose sha256 equals the event's data_hash.
// The chain committed to that hash, so a match is the payload.

import { postedDataHash, bytesToHex, base64ToBytes } from "@qorechain/rdk";

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_DEPTH = 24;
const MAX_CANDIDATES = 12_000;

function varint(b, i) {
  let v = 0, shift = 0;
  while (i < b.length && shift < 35) {
    const c = b[i++];
    v += (c & 0x7f) * 2 ** shift;
    if ((c & 0x80) === 0) return [v, i];
    shift += 7;
  }
  return undefined;
}

function addBytes(bytes, out, depth) {
  if (out.size >= MAX_CANDIDATES || !bytes.length) return;
  out.set(bytesToHex(postedDataHash(bytes)), bytes);
  if (depth > MAX_DEPTH) return;
  let i = 0;
  const nested = [];
  while (i < bytes.length) {
    const k = varint(bytes, i);
    if (!k || k[0] === 0) return;
    i = k[1];
    const wire = k[0] & 7;
    if (wire === 0) {
      const v = varint(bytes, i);
      if (!v) return;
      i = v[1];
    } else if (wire === 1) i += 8;
    else if (wire === 5) i += 4;
    else if (wire === 2) {
      const len = varint(bytes, i);
      if (!len || len[1] + len[0] > bytes.length) return;
      nested.push(bytes.subarray(len[1], len[1] + len[0]));
      i = len[1] + len[0];
    } else return;
  }
  for (const n of nested) addBytes(n, out, depth + 1);
}

function walk(node, out, depth = 0) {
  if (out.size >= MAX_CANDIDATES || depth > MAX_DEPTH) return;
  if (typeof node === "string") {
    if (node.length >= 8 && node.length % 4 === 0 && B64.test(node)) {
      try { addBytes(base64ToBytes(node), out, 0); } catch { /* not b64 */ }
    }
    return;
  }
  if (Array.isArray(node)) {
    for (const x of node) walk(x, out, depth + 1);
    return;
  }
  if (node && typeof node === "object") {
    for (const v of Object.values(node)) walk(v, out, depth + 1);
  }
}

/** Find payload bytes in `tx` whose postedDataHash equals `wantHash` (hex, optional 0x). */
export function recoverPayloadByHash(tx, wantHash) {
  const want = String(wantHash).replace(/^0x/i, "").toLowerCase();
  const out = new Map();
  walk(tx, out);
  return out.get(want);
}
