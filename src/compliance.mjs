// Compliance payloads carried in a sealed payment instruction (#22). Pure functions, no I/O.
//
//   ISO 11649 RF creditor reference  the structured reference of the Swiss QR-bill (SCOR):
//                                    "RF" + 2 check digits + up to 21 letters/digits, mod 97 = 1
//   FATF Travel Rule, IVMS101        originator and beneficiary (name, wallet address, country,
//                                    LEI), sealed in a compact form, expanded to IVMS101 on open
//   ISO 20022 camt.054               the auditor's reconciliation as a debit/credit notification
//
// Size budget. A sealed post to 3 recipients is ~5.4 KB before any user text (three ML-KEM-1024
// ciphertexts), and qledger-v1 takes 6 KiB per post (QLEDGER_MAX_POST_BYTES). Every text limit
// below is in *sealed* bytes, i.e. after JSON escaping, so the worst case is known and tested:
// memo 280 + ref 35 + Travel Rule at its limits still fits (test/compliance.test.mjs).

import { decodeQledgerTx } from "@qorechain/rdk";
import { senderOf } from "./replay.mjs";

export const MEMO_MAX = 280;
export const REF_MAX = 35; // ISO 20022 EndToEndId is Max35Text
export const NAME_MAX = 35; // each name part of a natural person
export const LEGAL_NAME_MAX = 50;
export const ACCOUNT_MAX = 64;

/** Bytes a string takes inside the sealed JSON body (UTF-8, after JSON escaping). */
export const sealedBytes = (s) => Buffer.byteLength(JSON.stringify(String(s))) - 2;

const CONTROL = /[\u0000-\u001F\u007F]/;
const CONTROL_BUT_WHITESPACE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/;

function checkText(s, max, what, control = CONTROL) {
  const v = String(s ?? "");
  if (control.test(v)) throw new Error(`${what} contains control characters`);
  if (sealedBytes(v) > max) throw new Error(`${what} is limited to ${max} sealed bytes (it has ${sealedBytes(v)})`);
  return v;
}

/** The memo as it will be sealed: at most 280 sealed bytes, no control characters but tab/newline. */
export const checkMemo = (memo) => checkText(memo, MEMO_MAX, "memo", CONTROL_BUT_WHITESPACE);

// ---------- ISO 7064 mod 97-10 (RF references, LEI) ----------

/** The number a string of letters and digits stands for (A=10 … Z=35), mod 97. */
function mod97(s) {
  let r = 0;
  for (const ch of s) {
    const v = parseInt(ch, 36);
    r = v < 10 ? (r * 10 + v) % 97 : (r * 100 + v) % 97;
  }
  return r;
}

const RF_SHAPE = /^RF[0-9]{2}[A-Z0-9]{1,21}$/;
export const rfCompact = (ref) => String(ref ?? "").replace(/\s+/g, "").toUpperCase();

/**
 * ISO 11649: "RF" + 2 check digits (02–98) + 1–21 letters/digits; body + "RF" + check digits ≡ 1
 * (mod 97). 00, 01 and 99 also satisfy the congruence (aliases of 97, 98, 02) but are never issued
 * and strict bank validators refuse them, so we do too.
 */
export function rfValid(ref) {
  const r = rfCompact(ref);
  if (!RF_SHAPE.test(r)) return false;
  const cd = Number(r.slice(2, 4));
  if (cd < 2 || cd > 98) return false;
  return mod97(r.slice(4) + r.slice(0, 4)) === 1;
}

/** Match a verified transfer from another L2 account to the invoice's RF and recipient. */
export function matchesInvoice(row, { ref, payee }, txBytes) {
  return row.valid && row.kind === "transfer" && rfCompact(row.ref) === ref &&
    row.to === payee && senderOf(decodeQledgerTx(txBytes)) !== payee;
}

/** An RF creditor reference for an invoice number: its letters and digits, upper-cased, checked. */
export function rfMake(invoice) {
  const body = String(invoice ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!body) throw new Error(`${invoice} has no letters or digits to make an RF reference from`);
  if (body.length > 21) throw new Error(`an RF reference carries at most 21 letters and digits; ${invoice} has ${body.length}`);
  const cd = 98 - mod97(`${body}RF00`);
  return `RF${String(cd).padStart(2, "0")}${body}`;
}

/** Print form: groups of four, as on a QR-bill. */
export const rfFormat = (ref) => rfCompact(ref).replace(/(.{4})(?=.)/g, "$1 ");

/**
 * A payment reference as it will be sealed. Anything that starts with "RF" + two digits claims to
 * be an ISO 11649 reference: it must pass the check and is stored in electronic form (no spaces,
 * upper case). Other references are free text, at most 35 sealed bytes, no control characters.
 */
export function checkRef(ref) {
  const raw = String(ref ?? "");
  const r = rfCompact(raw);
  if (/^RF[0-9]{2}/.test(r)) {
    if (!rfValid(r)) throw new Error(`${raw} is not a valid ISO 11649 RF reference: wrong check digits or format (make one with: bergwacht rf <invoice>)`);
    return r;
  }
  return checkText(raw, REF_MAX, "reference");
}

/** ISO 17442 Legal Entity Identifier: 18 letters/digits + 2 check digits, mod 97 = 1. */
export function leiValid(lei) {
  const s = String(lei ?? "");
  return /^[A-Z0-9]{18}[0-9]{2}$/.test(s) && mod97(s) === 1;
}

// ---------- FATF Travel Rule (IVMS101) ----------
//
// Sealed compact form, one object per party (keys kept short: the post has ~700 bytes to spare):
//   natural person  { f: family name, g?: given name, c?: country of residence,    a: account }
//   legal person    { n: legal name,  l?: LEI,        c?: country of registration, a: account }
// The name key tells the two apart (f = natural, n = legal), so no type field is sealed.
// toIvms101 / fromIvms101 map it to and from the IVMS101 data model without loss.

function party(p, role) {
  if (!p || typeof p !== "object") throw new Error(`Travel Rule: no ${role}`);
  const out = {};
  if (p.type === "natural") {
    out.f = checkText(p.family, NAME_MAX, `${role} family name`);
    if (!out.f) throw new Error(`Travel Rule: ${role} has no family name`);
    if (p.given !== undefined && p.given !== "") out.g = checkText(p.given, NAME_MAX, `${role} given name`);
    if (p.lei !== undefined) throw new Error(`Travel Rule: ${role} is a natural person and cannot have an LEI`);
  } else if (p.type === "legal") {
    out.n = checkText(p.name, LEGAL_NAME_MAX, `${role} legal name`);
    if (!out.n) throw new Error(`Travel Rule: ${role} has no legal name`);
    if (p.lei !== undefined) {
      if (!leiValid(p.lei)) throw new Error(`Travel Rule: ${role} LEI ${p.lei} fails the ISO 17442 check`);
      out.l = p.lei;
    }
  } else {
    throw new Error(`Travel Rule: ${role} type must be "natural" or "legal", not ${JSON.stringify(p.type)}`);
  }
  if (p.country !== undefined) {
    if (!/^[A-Z]{2}$/.test(String(p.country))) throw new Error(`Travel Rule: ${role} country must be an ISO 3166 alpha-2 code like CH`);
    out.c = p.country;
  }
  const a = String(p.account ?? "");
  if (!new RegExp(`^[A-Za-z0-9]{1,${ACCOUNT_MAX}}$`).test(a)) throw new Error(`Travel Rule: ${role} account must be 1–${ACCOUNT_MAX} letters/digits (a wallet address)`);
  out.a = a;
  return out;
}

/**
 * The Travel Rule record to seal, from two profiles:
 *   { type: "natural", family, given?, country?, account } | { type: "legal", name, lei?, country?, account }
 */
export function travelRule({ originator, beneficiary }) {
  return { o: party(originator, "originator"), b: party(beneficiary, "beneficiary") };
}

const PARTY_KEYS = { natural: ["f", "g", "c", "a"], legal: ["n", "l", "c", "a"] };

/** Compact party → profile, or an error string. */
function compactToProfile(p, role) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return `Travel Rule: no ${role}`;
  if (p.f !== undefined && p.n !== undefined) return `Travel Rule: ${role} has both a family name and a legal name`;
  const natural = p.f !== undefined;
  const allowed = PARTY_KEYS[natural ? "natural" : "legal"];
  const extra = Object.keys(p).filter((k) => !allowed.includes(k));
  if (extra.length) {
    if (natural && extra.includes("l")) return `Travel Rule: ${role} is a natural person and cannot have an LEI`;
    return `Travel Rule: ${role} has unknown fields ${extra.join(", ")}`;
  }
  const str = (v) => (v === undefined || typeof v === "string" ? v : String(v));
  return natural
    ? { type: "natural", family: str(p.f), given: str(p.g), country: p.c, account: str(p.a) }
    : { type: "legal", name: str(p.n), lei: p.l, country: p.c, account: str(p.a) };
}

/**
 * Re-validate a Travel Rule record opened from a sealed post: the payer's client may not be ours.
 * @returns {string[]} problems; empty when the record passes every rule `travelRule` applies.
 */
export function checkTravelRule(tr) {
  if (!tr || typeof tr !== "object" || Array.isArray(tr)) return ["Travel Rule: not an object"];
  const errs = [];
  const extra = Object.keys(tr).filter((k) => k !== "o" && k !== "b");
  if (extra.length) errs.push(`Travel Rule: unknown fields ${extra.join(", ")}`);
  for (const [k, role] of [["o", "originator"], ["b", "beneficiary"]]) {
    const r = compactToProfile(tr[k], role);
    if (typeof r === "string") errs.push(r);
    else {
      for (const f of Object.keys(r)) if (r[f] === undefined) delete r[f];
      try { party(r, role); } catch (e) { errs.push(e.message); }
    }
  }
  return errs;
}

/** Text for a terminal: C0, DEL and C1 control characters (escape sequences) → U+FFFD. */
export const printable = (s) => String(s ?? "").replace(/[\u0000-\u001F\u007F-\u009F]/g, "\uFFFD");

/** Display name of a compact party. */
export const partyName = (p) => (isNatural(p) ? [p.g, p.f].filter(Boolean).join(" ") : p.n);
const isNatural = (p) => p.f !== undefined;

function ivmsPerson(p) {
  if (isNatural(p)) {
    const id = { primaryIdentifier: p.f };
    if (p.g !== undefined) id.secondaryIdentifier = p.g;
    id.nameIdentifierType = "LEGL";
    const np = { name: { nameIdentifier: [id] } };
    if (p.c !== undefined) np.countryOfResidence = p.c;
    return { naturalPerson: np };
  }
  const lp = { name: { nameIdentifier: [{ legalPersonName: p.n, legalPersonNameIdentifierType: "LEGL" }] } };
  if (p.l !== undefined) lp.nationalIdentification = { nationalIdentifier: p.l, nationalIdentifierType: "LEIX" };
  if (p.c !== undefined) lp.countryOfRegistration = p.c;
  return { legalPerson: lp };
}

/** The compact sealed record as IVMS101 Originator / Beneficiary. */
export function toIvms101(tr) {
  return {
    originator: { originatorPersons: [ivmsPerson(tr.o)], accountNumber: [tr.o.a] },
    beneficiary: { beneficiaryPersons: [ivmsPerson(tr.b)], accountNumber: [tr.b.a] },
  };
}

function fromPerson(person, accounts, role) {
  if (!person || !Array.isArray(accounts) || accounts.length !== 1) throw new Error(`IVMS101: ${role} needs one person and one account`);
  if (person.naturalPerson) {
    const np = person.naturalPerson;
    const id = np.name?.nameIdentifier?.[0] ?? {};
    return { type: "natural", family: id.primaryIdentifier, ...(id.secondaryIdentifier !== undefined && { given: id.secondaryIdentifier }), ...(np.countryOfResidence !== undefined && { country: np.countryOfResidence }), account: accounts[0] };
  }
  if (person.legalPerson) {
    const lp = person.legalPerson;
    const id = lp.name?.nameIdentifier?.[0] ?? {};
    const ni = lp.nationalIdentification;
    if (ni && ni.nationalIdentifierType !== "LEIX") throw new Error(`IVMS101: only an LEI (LEIX) is carried for the ${role}`);
    return { type: "legal", name: id.legalPersonName, ...(ni && { lei: ni.nationalIdentifier }), ...(lp.countryOfRegistration !== undefined && { country: lp.countryOfRegistration }), account: accounts[0] };
  }
  throw new Error(`IVMS101: ${role} is neither a natural nor a legal person`);
}

/** IVMS101 Originator / Beneficiary (one person each) → the compact sealed record, validated. */
export function fromIvms101(ivms) {
  const o = ivms?.originator, b = ivms?.beneficiary;
  return travelRule({
    originator: fromPerson(o?.originatorPersons?.[0], o?.accountNumber, "originator"),
    beneficiary: fromPerson(b?.beneficiaryPersons?.[0], b?.accountNumber, "beneficiary"),
  });
}

// ---------- ISO 20022 camt.054 ----------

const XML_INVALID = /[^\t\n\r\x20-퟿-�\u{10000}-\u{10FFFF}]/gu;

/** Text for an XML element or attribute: markup escaped, characters XML 1.0 cannot carry → U+FFFD. */
export function xmlEscape(s) {
  return String(s)
    .replace(XML_INVALID, "�")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** uQOR (integer string) → QOR decimal, exact. */
export function uqorToDecimal(u) {
  const v = BigInt(u);
  const neg = v < 0n;
  const a = neg ? -v : v;
  const frac = String(a % 1_000_000n).padStart(6, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${a / 1_000_000n}${frac ? `.${frac}` : ""}`;
}

/**
 * A reconciled audit row → a camt.054 entry. Names come ONLY from the sealed Travel Rule record,
 * and only when it passes re-validation; otherwise NOTPROVIDED (never the auditor's local profiles).
 * @param {object} r  { seq, amount, ref, memo, l2Tx, payer, payee, stage, tr? }
 * @param {(who: string) => string} accountOf  role or address → wallet address
 */
export function camtEntry(r, accountOf = (w) => w) {
  const tr = r.tr !== undefined && checkTravelRule(r.tr).length === 0 ? r.tr : undefined;
  const side = (who, p) => ({ name: p ? partyName(p) : "NOTPROVIDED", account: accountOf(who) });
  return {
    seq: r.seq, amount: r.amount, ref: r.ref, memo: r.memo, l2Tx: r.l2Tx,
    status: r.stage === "final" || r.stage === "withdrawn" ? "BOOK" : "PDNG",
    debtor: side(r.payer, tr?.o), creditor: side(r.payee, tr?.b),
  };
}

/**
 * `audit [from] [to] [--iso20022 [-|file.xml]]`: the flag takes a value only when it is "-" or a
 * path ending in .xml, so `--iso20022 0 22` keeps 0 and 22 as the inbox range.
 */
export function auditArgs(args) {
  const range = [];
  let iso;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--iso20022") {
      const v = args[i + 1];
      if (v !== undefined && (v === "-" || /\.xml$/i.test(v))) { iso = v; i++; } else iso = true;
    } else range.push(args[i]);
  }
  return { range, iso };
}

/** Split text into pieces of at most n characters (code points), before escaping. */
function chunks(s, n) {
  const cps = [...String(s)];
  const out = [];
  for (let i = 0; i < cps.length; i += n) out.push(cps.slice(i, i + n).join(""));
  return out;
}

// A tiny element tree: [tag, children | text, attrs?]; text is always escaped.
function render(node, depth = 0) {
  const [tag, inner, attrs] = node;
  const pad = "  ".repeat(depth);
  const at = attrs ? Object.entries(attrs).map(([k, v]) => ` ${k}="${xmlEscape(v)}"`).join("") : "";
  if (Array.isArray(inner)) {
    const kids = inner.filter(Boolean);
    return `${pad}<${tag}${at}>\n${kids.map((k) => render(k, depth + 1)).join("\n")}\n${pad}</${tag}>`;
  }
  return `${pad}<${tag}${at}>${xmlEscape(inner)}</${tag}>`;
}

const acct = (id) => ["Id", [["Othr", [["Id", id]]]]];

function remittance(ref, memo) {
  const lines = memo ? chunks(memo, 140) : [];
  if (ref && rfValid(ref)) {
    const strd = [];
    for (let i = 0; i < Math.max(1, lines.length); i += 3) {
      strd.push(["Strd", [
        i === 0 && ["CdtrRefInf", [["Tp", [["CdOrPrtry", [["Cd", "SCOR"]]], ["Issr", "ISO"]]], ["Ref", ref]]],
        ...lines.slice(i, i + 3).map((l) => ["AddtlRmtInf", l]),
      ]]);
    }
    return ["RmtInf", strd];
  }
  const ustrd = [...(ref ? [ref] : []), ...lines];
  return ustrd.length ? ["RmtInf", ustrd.map((l) => ["Ustrd", l])] : undefined;
}

function entry(e, account) {
  const amt = uqorToDecimal(e.amount);
  const ind = e.debtor?.account === account ? "DBIT" : "CRDT";
  const party = (role, p) => [
    [role, [["Pty", [["Nm", p?.name ?? "NOTPROVIDED"]]]]],
    p?.account && [`${role}Acct`, [acct(p.account)]],
  ];
  return ["Ntry", [
    ["NtryRef", String(e.seq)],
    ["Amt", amt, { Ccy: "QOR" }],
    ["CdtDbtInd", ind],
    ["Sts", [["Cd", e.status === "BOOK" ? "BOOK" : "PDNG"]]],
    ["BkTxCd", [["Prtry", [["Cd", "BERGWACHT-L2"], ["Issr", "Bergwacht"]]]]],
    ["NtryDtls", [["TxDtls", [
      ["Refs", [["EndToEndId", e.ref || "NOTPROVIDED"]]],
      ["Amt", amt, { Ccy: "QOR" }],
      ["CdtDbtInd", ind],
      ["RltdPties", [...party("Dbtr", e.debtor), ...party("Cdtr", e.creditor)]],
      remittance(e.ref, e.memo),
      e.l2Tx && ["AddtlTxInf", `Bergwacht inbox post ${e.seq}, L2 tx SHA-256 ${e.l2Tx}`],
    ]]]],
  ]];
}

/**
 * ISO 20022 camt.054 (BankToCustomerDebitCreditNotification), one Ntfctn per account.
 * @param {{ msgId: string, createdAt: string, notifications: { id: string, account: string, owner?: string,
 *   entries: { seq, amount, ref, memo, l2Tx, status: "BOOK"|"PDNG", debtor: {name, account}, creditor: {name, account} }[] }[] }} p
 * @returns {string} the XML document
 */
export function camt054({ msgId, createdAt, notifications }) {
  const doc = ["BkToCstmrDbtCdtNtfctn", [
    ["GrpHdr", [["MsgId", msgId], ["CreDtTm", createdAt]]],
    ...notifications.map((n) => ["Ntfctn", [
      ["Id", n.id],
      ["CreDtTm", createdAt],
      ["Acct", [acct(n.account), ["Ccy", "QOR"], n.owner && ["Ownr", [["Nm", n.owner]]]]],
      ...n.entries.map((e) => entry(e, n.account)),
    ]]),
  ]];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.054.001.08">\n${render(doc, 1)}\n</Document>\n`;
}
