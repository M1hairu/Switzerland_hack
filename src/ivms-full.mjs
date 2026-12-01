// One IVMS101 natural-person identifier in a one-recipient seal (#94).
//
// The 3-recipient post already spends its 6 KiB on memo, ref and the short Travel Rule names.
// This module answers a narrower question: can ONE natural person, with the existing name fields
// plus a geographic address or a date and place of birth, fit a post to a single recipient?
//
// Estimate, not a measured envelope. Bytes are the compact JSON (UTF-8) plus one ML-KEM-1024
// ciphertext (KEM_CIPHERTEXT_SIZE, 1568) plus the post header sealInstruction already prepends:
// MAGIC | version | SHA-256 of the L2 transaction. QLEDGER_MAX_POST_BYTES is 6144.
// Recipients other than 1 are refused even when that one-ciphertext estimate would fit.

import { KEM_CIPHERTEXT_SIZE, QLEDGER_MAX_POST_BYTES } from "@qorechain/rdk";
import { MAGIC } from "./sealed.mjs";

/** BWSI | version byte | 32-byte L2 tx hash. */
export const POST_HEADER_BYTES = MAGIC.length + 1 + 32;

const ALPHA2 = /^[A-Z]{2}$/;
const CONTROL = /[\u0000-\u001F\u007F]/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ACCOUNT = /^[A-Za-z0-9]{1,64}$/;

const TOP_KEYS = ["family", "given", "country", "account", "geographicAddress", "dateAndPlaceOfBirth"];
const ADDR_KEYS = ["street", "postCode", "town", "country"];
const DOB_KEYS = ["date", "town", "country"];

function isObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function unknown(obj, allowed, what) {
  const extra = Object.keys(obj).filter((k) => !allowed.includes(k));
  if (extra.length) throw new Error(`IVMS101: ${what} has unknown fields ${extra.join(", ")}`);
}

function text(s, what) {
  if (typeof s !== "string" || s.length === 0) throw new Error(`IVMS101: ${what} is required`);
  if (CONTROL.test(s)) throw new Error(`IVMS101: ${what} contains control characters`);
  return s;
}

function country(s, what) {
  if (typeof s !== "string" || !ALPHA2.test(s)) throw new Error(`IVMS101: ${what} must be an ISO 3166-1 alpha-2 code`);
  return s;
}

function calendarDate(s) {
  if (typeof s !== "string" || !DATE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function geographicAddress(v) {
  if (v === undefined) return undefined;
  if (!isObject(v)) throw new Error("IVMS101: geographic address must be an object");
  unknown(v, ADDR_KEYS, "geographic address");
  return {
    s: text(v.street, "street"),
    p: text(v.postCode, "post code"),
    t: text(v.town, "town"),
    c: country(v.country, "geographic address country"),
  };
}

function dateAndPlaceOfBirth(v) {
  if (v === undefined) return undefined;
  if (!isObject(v)) throw new Error("IVMS101: date and place of birth must be an object");
  unknown(v, DOB_KEYS, "date and place of birth");
  if (!calendarDate(v.date)) throw new Error("IVMS101: date of birth must be a calendar date YYYY-MM-DD");
  return {
    d: v.date,
    t: text(v.town, "town of birth"),
    c: country(v.country, "country of birth"),
  };
}

/**
 * Compact sealed form of one natural person. Keys stay short, in this order:
 *   f family, g given, c country of residence, a account,
 *   addr { s street, p postCode, t town, c country },
 *   dob { d date, t town, c country }.
 * Absent optional parts are omitted. At least one of addr and dob is present.
 */
export function compactIvms(record) {
  if (!isObject(record)) throw new Error("IVMS101: record must be an object");
  unknown(record, TOP_KEYS, "record");
  const family = text(record.family, "family name");
  const given = record.given !== undefined && record.given !== "" ? text(record.given, "given name") : undefined;
  const residence = country(record.country, "country of residence");
  let account;
  if (record.account !== undefined && record.account !== "") {
    if (typeof record.account !== "string" || !ACCOUNT.test(record.account)) {
      throw new Error("IVMS101: account must be 1–64 letters or digits (a wallet address)");
    }
    account = record.account;
  }
  const addr = geographicAddress(record.geographicAddress);
  const dob = dateAndPlaceOfBirth(record.dateAndPlaceOfBirth);
  if (!addr && !dob) throw new Error("IVMS101: a natural person needs a geographic address or a date and place of birth");
  const out = { f: family };
  if (given !== undefined) out.g = given;
  out.c = residence;
  if (account !== undefined) out.a = account;
  if (addr) out.addr = addr;
  if (dob) out.dob = dob;
  return out;
}

/**
 * @param {object} record natural person: family, given?, country, account?, and
 *   geographicAddress { street, postCode, town, country } and/or
 *   dateAndPlaceOfBirth { date, town, country }. Countries are ISO 3166-1 alpha-2.
 * @param {number} recipients how many ML-KEM recipients the post would carry
 * @returns {{ ok: boolean, bytes: number }} bytes is compact JSON + one ML-KEM-1024
 *   ciphertext + the sealed post header. ok is true only for exactly one recipient
 *   when that estimate is within QLEDGER_MAX_POST_BYTES. Both identifiers are kept
 *   when the same estimate fits, and refused when it does not.
 */
export function fit(record, recipients) {
  const bytes = Buffer.byteLength(JSON.stringify(compactIvms(record))) + KEM_CIPHERTEXT_SIZE + POST_HEADER_BYTES;
  return { ok: recipients === 1 && bytes <= QLEDGER_MAX_POST_BYTES, bytes };
}
