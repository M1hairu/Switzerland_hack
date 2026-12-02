// Compliance payloads (#22): ISO 11649 RF creditor reference, FATF Travel Rule data in IVMS101
// shape inside the sealed instruction, ISO 20022 camt.054 export of the auditor's reconciliation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  qledgerKeypairFromSeed, kemKeypairFromSeed, signQledgerTx, encodeQledgerTx, QLEDGER_MAX_POST_BYTES,
} from "@qorechain/rdk";
import { sealInstruction, openInstruction } from "../src/sealed.mjs";
import {
  checkTravelRule, camtEntry, printable, auditArgs,
  rfValid, rfMake, checkRef, checkMemo, leiValid, travelRule, toIvms101, fromIvms101, sealedBytes,
  camt054, xmlEscape, uqorToDecimal, partyName, MEMO_MAX, REF_MAX, NAME_MAX, LEGAL_NAME_MAX, ACCOUNT_MAX,
} from "../src/compliance.mjs";

const ROOT = resolve(import.meta.dirname, "..");

// ---------- ISO 11649 RF creditor reference ----------

test("RF: published and independently computed references pass the mod-97 check", () => {
  // ISO 11649 / Swiss QR-bill SCOR example; the others computed with a separate Python mod-97
  for (const r of ["RF18539007547034", "RF18 5390 0754 7034", "RF73INV20260042", "RF04BERGWACHT2026", "RF25A", "RF43Z9Z9Z9Z9Z9Z9Z9Z9Z9Z9Z"]) {
    assert.equal(rfValid(r), true, r);
  }
});

test("RF: every wrong check digit, a changed body digit, a transposition, bad shape are refused", () => {
  for (let cd = 0; cd < 100; cd++) {
    const r = `RF${String(cd).padStart(2, "0")}539007547034`;
    assert.equal(rfValid(r), cd === 18, r);
  }
  assert.equal(rfValid("RF18539007547035"), false); // last body digit changed
  assert.equal(rfValid("RF18539007547043"), false); // last two digits swapped
  assert.equal(rfValid("RF73INV20260043"), false);
  assert.equal(rfValid("RF73INW20260042"), false); // a letter changed (letters count in the checksum)
  assert.equal(rfValid("RF18"), false); // no body
  assert.equal(rfValid(`RF29${"1".repeat(22)}`), false); // body of 22: mod 97 holds, but ISO 11649 allows 21
  assert.equal(rfValid("RF18-5390-0754-7034"), false); // hyphen is not in the alphabet
  assert.equal(rfValid("XX18539007547034"), false);
  assert.equal(rfValid(""), false);
});

test("RF: check digits 00, 01 and 99 are refused even where mod 97 holds (aliases of 97, 98, 02)", () => {
  // same bodies, the canonical check digits (computed with a separate Python mod-97) pass
  assert.equal(rfValid("RF02INV26"), true);
  assert.equal(rfValid("RF97INV62"), true);
  assert.equal(rfValid("RF98INV44"), true);
  assert.equal(rfValid("RF99INV26"), false);
  assert.equal(rfValid("RF00INV62"), false);
  assert.equal(rfValid("RF01INV44"), false);
  assert.throws(() => checkRef("RF99INV26"), /check digit/);
  assert.equal(rfMake("INV26"), "RF02INV26");
  assert.equal(rfMake("INV44"), "RF98INV44");
});

test("RF: made from an invoice number, round-trips through the check", () => {
  assert.equal(rfMake("INV-2026-0042"), "RF73INV20260042");
  assert.equal(rfMake("539007547034"), "RF18539007547034");
  assert.equal(rfMake("a"), "RF25A");
  for (let i = 0; i < 200; i++) {
    const body = randomBytes(1 + (i % 21)).toString("base64").replace(/[^A-Za-z0-9]/g, "").slice(0, 21) || "Q";
    assert.equal(rfValid(rfMake(body)), true, body);
  }
  assert.throws(() => rfMake("---"), /no letters or digits/);
  assert.throws(() => rfMake("X".repeat(22)), /21/);
});

test("checkRef: RF refs are checked and normalised; other refs pass if short and printable", () => {
  assert.equal(checkRef("RF18539007547034"), "RF18539007547034");
  assert.equal(checkRef("rf18 5390 0754 7034"), "RF18539007547034");
  assert.throws(() => checkRef("RF19539007547034"), /check digit/);
  assert.throws(() => checkRef("RF18 5390 0754 7035"), /check digit/);
  assert.equal(checkRef("INV-2026-0042"), "INV-2026-0042");
  assert.equal(checkRef("RFQ-2026-7"), "RFQ-2026-7"); // RF not followed by two digits: a free reference
  assert.equal(checkRef(""), "");
  assert.equal(checkRef("x".repeat(REF_MAX)), "x".repeat(REF_MAX));
  assert.throws(() => checkRef("x".repeat(REF_MAX + 1)), /35/);
  assert.throws(() => checkRef("INV\u0007"), /control/);
});

test("checkMemo: counted as sealed (JSON-escaped) bytes, control characters refused", () => {
  assert.equal(checkMemo("m".repeat(MEMO_MAX)), "m".repeat(MEMO_MAX));
  assert.throws(() => checkMemo("m".repeat(MEMO_MAX + 1)), /280/);
  assert.throws(() => checkMemo('"'.repeat(MEMO_MAX / 2 + 1)), /280/); // each " seals as \"
  assert.equal(checkMemo("é".repeat(MEMO_MAX / 2)).length, MEMO_MAX / 2);
  assert.throws(() => checkMemo("line\u0001"), /control/);
  assert.equal(sealedBytes('a"b\\'), 6);
});

// ---------- FATF Travel Rule, IVMS101 ----------

const PROFILES = JSON.parse(readFileSync(join(ROOT, "config/travel-rule-profiles.json"), "utf8"));
const anaWallet = "qor1" + "a".repeat(39);
const benWallet = "qor1" + "b".repeat(39);

test("LEI: ISO 17442 mod-97 check", () => {
  assert.equal(leiValid("BERGWACHTDEMO0000019"), true);
  assert.equal(leiValid("BERGWACHTDEMO0000018"), false);
  assert.equal(leiValid("BERGWACHTDEMO000019"), false);
});

test("profiles in the repo are fictional, valid and give a Travel Rule record", () => {
  assert.deepEqual(Object.keys(PROFILES).sort(), ["ana", "ben"]);
  const tr = travelRule({ originator: { ...PROFILES.ana, account: anaWallet }, beneficiary: { ...PROFILES.ben, account: benWallet } });
  assert.equal(tr.o.a, anaWallet);
  assert.equal(tr.b.a, benWallet);
  assert.match(partyName(tr.o), /Ana/);
  assert.match(partyName(tr.b), /Fromagerie/);
});

test("travelRule refuses what IVMS101 or the size budget would not take", () => {
  const ok = { type: "natural", family: "Alpenrose", given: "Ana", country: "CH", account: anaWallet };
  const legal = { type: "legal", name: "Ben's Fromagerie GmbH", lei: "BERGWACHTDEMO0000019", country: "CH", account: benWallet };
  assert.ok(travelRule({ originator: ok, beneficiary: legal }));
  const bad = (o, re) => assert.throws(() => travelRule({ originator: o, beneficiary: legal }), re);
  bad({ ...ok, family: "" }, /name/);
  bad({ ...ok, family: "x".repeat(NAME_MAX + 1) }, /35/);
  bad({ ...ok, given: "x".repeat(NAME_MAX + 1) }, /35/);
  bad({ ...ok, country: "Switzerland" }, /country/);
  bad({ ...ok, account: "" }, /account/);
  bad({ ...ok, account: "q".repeat(ACCOUNT_MAX + 1) }, /account/);
  bad({ ...ok, account: "qor1<x>" }, /account/);
  bad({ ...ok, lei: "BERGWACHTDEMO0000019" }, /LEI/); // only a legal person has an LEI
  bad({ ...ok, type: "robot" }, /type/);
  bad({ ...ok, family: "Al\u0000penrose" }, /control/);
  assert.throws(() => travelRule({ originator: ok, beneficiary: { ...legal, lei: "BERGWACHTDEMO0000018" } }), /LEI/);
  assert.throws(() => travelRule({ originator: ok, beneficiary: { ...legal, name: "x".repeat(LEGAL_NAME_MAX + 1) } }), /name/);
  assert.throws(() => travelRule({ originator: ok }), /beneficiary/);
});

test("IVMS101: the full record maps to the compact sealed form and back, unchanged", () => {
  const tr = travelRule({ originator: { ...PROFILES.ana, account: anaWallet }, beneficiary: { ...PROFILES.ben, account: benWallet } });
  const ivms = toIvms101(tr);
  const op = ivms.originator.originatorPersons[0];
  assert.ok(op.naturalPerson);
  assert.equal(op.naturalPerson.name.nameIdentifier[0].nameIdentifierType, "LEGL");
  assert.equal(op.naturalPerson.name.nameIdentifier[0].primaryIdentifier, PROFILES.ana.family);
  assert.equal(op.naturalPerson.name.nameIdentifier[0].secondaryIdentifier, PROFILES.ana.given);
  assert.equal(op.naturalPerson.countryOfResidence, PROFILES.ana.country);
  assert.deepEqual(ivms.originator.accountNumber, [anaWallet]);
  const bp = ivms.beneficiary.beneficiaryPersons[0].legalPerson;
  assert.equal(bp.name.nameIdentifier[0].legalPersonName, PROFILES.ben.name);
  assert.equal(bp.name.nameIdentifier[0].legalPersonNameIdentifierType, "LEGL");
  assert.deepEqual(bp.nationalIdentification, { nationalIdentifier: PROFILES.ben.lei, nationalIdentifierType: "LEIX" });
  assert.equal(bp.countryOfRegistration, PROFILES.ben.country);
  assert.deepEqual(ivms.beneficiary.accountNumber, [benWallet]);
  assert.deepEqual(fromIvms101(ivms), tr);
  assert.deepEqual(toIvms101(fromIvms101(ivms)), ivms);
});

test("IVMS101: exact shape of a natural originator and a legal beneficiary", () => {
  const tr = travelRule({
    originator: { type: "natural", family: "Alpenrose", given: "Ana", country: "CH", account: anaWallet },
    beneficiary: { type: "legal", name: "Ben's Fromagerie GmbH", lei: "BERGWACHTDEMO0000019", country: "LI", account: benWallet },
  });
  assert.deepEqual(toIvms101(tr), {
    originator: {
      originatorPersons: [{ naturalPerson: {
        name: { nameIdentifier: [{ primaryIdentifier: "Alpenrose", secondaryIdentifier: "Ana", nameIdentifierType: "LEGL" }] },
        countryOfResidence: "CH",
      } }],
      accountNumber: [anaWallet],
    },
    beneficiary: {
      beneficiaryPersons: [{ legalPerson: {
        name: { nameIdentifier: [{ legalPersonName: "Ben's Fromagerie GmbH", legalPersonNameIdentifierType: "LEGL" }] },
        nationalIdentification: { nationalIdentifier: "BERGWACHTDEMO0000019", nationalIdentifierType: "LEIX" },
        countryOfRegistration: "LI",
      } }],
      accountNumber: [benWallet],
    },
  });
  // and the other way round: a legal originator, a natural beneficiary without optional fields
  const tr2 = travelRule({
    originator: { type: "legal", name: "Ben's Fromagerie GmbH", account: benWallet },
    beneficiary: { type: "natural", family: "Alpenrose", account: anaWallet },
  });
  assert.deepEqual(toIvms101(tr2), {
    originator: { originatorPersons: [{ legalPerson: { name: { nameIdentifier: [{ legalPersonName: "Ben's Fromagerie GmbH", legalPersonNameIdentifierType: "LEGL" }] } } }], accountNumber: [benWallet] },
    beneficiary: { beneficiaryPersons: [{ naturalPerson: { name: { nameIdentifier: [{ primaryIdentifier: "Alpenrose", nameIdentifierType: "LEGL" }] } } }], accountNumber: [anaWallet] },
  });
});

test("IVMS101: a national identifier other than an LEI (RAID) is refused, not carried as one", () => {
  const tr = travelRule({ originator: { ...PROFILES.ana, account: anaWallet }, beneficiary: { ...PROFILES.ben, account: benWallet } });
  const ivms = toIvms101(tr);
  ivms.beneficiary.beneficiaryPersons[0].legalPerson.nationalIdentification.nationalIdentifierType = "RAID";
  assert.throws(() => fromIvms101(ivms), /LEI/);
});

test("checkTravelRule: an opened record is re-validated (the payer's client may not be ours)", () => {
  const tr = travelRule({ originator: { ...PROFILES.ana, account: anaWallet }, beneficiary: { ...PROFILES.ben, account: benWallet } });
  assert.deepEqual(checkTravelRule(tr), []);
  const bad = (mut, re) => {
    const t = structuredClone(tr);
    mut(t);
    const errs = checkTravelRule(t);
    assert.ok(errs.length > 0 && errs.some((e) => re.test(e)), `${JSON.stringify(t)} → ${JSON.stringify(errs)}`);
  };
  bad((t) => { t.o.f = "Alpen\u001b[31mrose"; }, /control/);
  bad((t) => { t.o.f = "x".repeat(NAME_MAX + 1); }, /35/);
  bad((t) => { t.b.n = "x".repeat(LEGAL_NAME_MAX + 1); }, /50/);
  bad((t) => { t.b.l = "BERGWACHTDEMO0000018"; }, /LEI/);
  bad((t) => { t.o.l = "BERGWACHTDEMO0000019"; }, /LEI/); // a natural person has no LEI
  bad((t) => { t.o.a = "qor1<script>"; }, /account/);
  bad((t) => { t.o.c = "che"; }, /country/);
  bad((t) => { t.o.x = "extra"; }, /unknown/);
  bad((t) => { t.o.n = "Both"; }, /both/);
  bad((t) => { delete t.b; }, /beneficiary/);
  assert.ok(checkTravelRule("not an object").length > 0);
  assert.ok(checkTravelRule(null).length > 0);
  assert.ok(checkTravelRule({ o: tr.o, b: tr.b, z: 1 }).some((e) => /unknown/.test(e)));
});

test("printable: control characters (C0, DEL, C1) cannot reach the terminal", () => {
  assert.equal(printable("a\u001b[31mb\u0007c\u009bd\u007f"), "a\uFFFD[31mb\uFFFDc\uFFFDd\uFFFD");
  assert.equal(printable("Gruyère 🧀 ok"), "Gruyère 🧀 ok");
  assert.equal(printable(undefined), "");
});

// ---------- sealing: round trip and the inbox size limit ----------

const chainId = "qorechain-diana";
const rollupId = "bergwacht-1";
const people = Object.fromEntries(["ana", "ben", "auditor"].map((n) => [n, { member: `qor1${n.padEnd(39, "q")}`, ...kemKeypairFromSeed(randomBytes(64)) }]));
const recipients = Object.values(people).map((p) => ({ member: p.member, encapsulationKey: p.publicKey }));
const payer = qledgerKeypairFromSeed(randomBytes(32));
const payee = qledgerKeypairFromSeed(randomBytes(32));

test("T19: Travel Rule data round-trips through seal → open for payer, payee and auditor", () => {
  const txBytes = encodeQledgerTx(signQledgerTx({ chainId, rollupId, ...payer, nonce: 3, to: payee.accountId, amount: 500_000 }));
  const tr = travelRule({ originator: { ...PROFILES.ana, account: anaWallet }, beneficiary: { ...PROFILES.ben, account: benWallet } });
  const post = sealInstruction({ chainId, rollupId, txBytes, recipients, body: { ref: checkRef("RF18539007547034"), memo: "12 × Gruyère AOP", payer: "ana", payee: "ben", tr } });
  for (const p of Object.values(people)) {
    const r = openInstruction({ chainId, rollupId, post, member: p.member, decapsulationKey: p.secretKey, txBytes });
    assert.equal(r.valid, true);
    assert.equal(r.body.ref, "RF18539007547034");
    assert.deepEqual(r.body.tr, tr);
    assert.deepEqual(toIvms101(r.body.tr), toIvms101(tr));
  }
});

test("worst case fits the inbox: 3 recipients, max memo, max ref, every IVMS101 field at its limit", () => {
  const u64 = 2n ** 64n - 1n;
  const txBytes = encodeQledgerTx(signQledgerTx({ chainId, rollupId, ...payer, nonce: u64, to: payee.accountId, amount: u64 }));
  // the limits are on sealed (JSON-escaped) bytes, so any text at the limit is the worst case
  const acct = "q".repeat(ACCOUNT_MAX);
  const lei = "BERGWACHTDEMO0000019";
  const variants = [
    [{ type: "natural", family: "x".repeat(NAME_MAX), given: "x".repeat(NAME_MAX), country: "CH", account: acct }, { type: "legal", name: "x".repeat(LEGAL_NAME_MAX), lei, country: "CH", account: acct }],
    [{ type: "legal", name: "x".repeat(LEGAL_NAME_MAX), lei, country: "CH", account: acct }, { type: "legal", name: "x".repeat(LEGAL_NAME_MAX), lei, country: "LI", account: acct }],
    [{ type: "natural", family: "x".repeat(NAME_MAX), given: "x".repeat(NAME_MAX), country: "CH", account: acct }, { type: "natural", family: "x".repeat(NAME_MAX), given: "x".repeat(NAME_MAX), country: "DE", account: acct }],
  ];
  let worst = 0;
  for (const [o, b] of variants) {
    const tr = travelRule({ originator: o, beneficiary: b });
    const memo = checkMemo('"'.repeat(MEMO_MAX / 2));
    const ref = checkRef("Z".repeat(REF_MAX));
    const post = sealInstruction({ chainId, rollupId, txBytes, recipients, body: { ref, memo, payer: "ana", payee: "ben", tr } });
    assert.ok(post.length <= QLEDGER_MAX_POST_BYTES, `post is ${post.length} bytes`);
    worst = Math.max(worst, post.length);
    const r = openInstruction({ chainId, rollupId, post, member: people.auditor.member, decapsulationKey: people.auditor.secretKey, txBytes });
    assert.deepEqual(r.body.tr, tr);
  }
  assert.equal(QLEDGER_MAX_POST_BYTES, 6144);
  console.log(`    worst-case sealed post: ${worst} of ${QLEDGER_MAX_POST_BYTES} bytes (3 recipients)`);
});

// ---------- ISO 20022 camt.054 ----------

const rows = [
  { seq: 7, amount: "500000", ref: "RF18539007547034", memo: "12 × Gruyère AOP", l2Tx: "ab".repeat(32), status: "BOOK", debtor: { name: "Ana Alpenrose", account: anaWallet }, creditor: { name: "Ben's Fromagerie GmbH", account: benWallet } },
  { seq: 9, amount: "1250000", ref: "INV-2026-0042", memo: "", l2Tx: "cd".repeat(32), status: "PDNG", debtor: { name: "Ben's Fromagerie GmbH", account: benWallet }, creditor: { name: "Ana Alpenrose", account: anaWallet } },
];
const createdAt = "2026-12-02T12:00:00Z";

/** Minimal well-formedness check: every tag closes in order, no stray '<' or '&'. */
function wellFormed(xml) {
  const body = xml.replace(/^<\?xml[^>]*\?>\s*/, "");
  const stack = [];
  const re = /<(\/?)([A-Za-z][\w.:-]*)((?:\s+[\w:-]+="[^"<&]*(?:&(?:amp|lt|gt|quot|apos);[^"<&]*)*")*)\s*(\/?)>/g;
  let last = 0, m;
  while ((m = re.exec(body))) {
    const text = body.slice(last, m.index);
    if (/[<>]/.test(text) || /&(?!(amp|lt|gt|quot|apos);)/.test(text)) return false;
    if (m[1]) { if (stack.pop() !== m[2]) return false; } else if (!m[4]) stack.push(m[2]);
    last = re.lastIndex;
  }
  return stack.length === 0 && !/[<>]/.test(body.slice(last));
}

test("uqorToDecimal: exact, trailing zeros trimmed", () => {
  assert.equal(uqorToDecimal("500000"), "0.5");
  assert.equal(uqorToDecimal("1250000"), "1.25");
  assert.equal(uqorToDecimal("1"), "0.000001");
  assert.equal(uqorToDecimal("3000000"), "3");
  assert.equal(uqorToDecimal("18446744073709551615"), "18446744073709.551615");
});

test("camt.054: notification for one account, debit/credit from its side, RF → Strd, other → Ustrd", () => {
  const xml = camt054({ msgId: "BW-1", createdAt, notifications: [{ id: "ana", account: anaWallet, owner: "Ana Alpenrose", entries: rows }] });
  assert.ok(wellFormed(xml), xml);
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt\.054\.001\.08">\s*<BkToCstmrDbtCdtNtfctn>/);
  assert.match(xml, /<GrpHdr>\s*<MsgId>BW-1<\/MsgId>\s*<CreDtTm>2026-12-02T12:00:00Z<\/CreDtTm>/);
  assert.match(xml, new RegExp(`<Acct>\\s*<Id>\\s*<Othr>\\s*<Id>${anaWallet}</Id>`));
  const entries = xml.split("<Ntry>").slice(1);
  assert.equal(entries.length, 2);
  assert.match(entries[0], /<Amt Ccy="QOR">0\.5<\/Amt>\s*<CdtDbtInd>DBIT<\/CdtDbtInd>/);
  assert.match(entries[0], /<Sts>\s*<Cd>BOOK<\/Cd>/);
  assert.match(entries[0], /<Refs>\s*<EndToEndId>RF18539007547034<\/EndToEndId>/);
  assert.match(entries[0], /<RmtInf>\s*<Strd>\s*<CdtrRefInf>\s*<Tp>\s*<CdOrPrtry>\s*<Cd>SCOR<\/Cd>[\s\S]*<Ref>RF18539007547034<\/Ref>/);
  assert.doesNotMatch(entries[0], /<Ustrd>/);
  assert.match(entries[0], /<Dbtr>\s*<Pty>\s*<Nm>Ana Alpenrose<\/Nm>/);
  assert.match(entries[0], /<Cdtr>\s*<Pty>\s*<Nm>Ben&apos;s Fromagerie GmbH<\/Nm>/);
  assert.match(entries[1], /<Amt Ccy="QOR">1\.25<\/Amt>\s*<CdtDbtInd>CRDT<\/CdtDbtInd>/);
  assert.match(entries[1], /<Sts>\s*<Cd>PDNG<\/Cd>/);
  assert.match(entries[1], /<RmtInf>\s*<Ustrd>INV-2026-0042<\/Ustrd>\s*<\/RmtInf>/);
  assert.doesNotMatch(entries[1], /<Strd>/);
});

test("camt.054: an RF-looking ref with a bad check digit is not exported as a structured SCOR ref", () => {
  const xml = camt054({ msgId: "BW-2", createdAt, notifications: [{ id: "ana", account: anaWallet, entries: [{ ...rows[0], ref: "RF19539007547034" }] }] });
  assert.doesNotMatch(xml, /<Strd>/);
  assert.match(xml, /<Ustrd>RF19539007547034<\/Ustrd>/);
});

test("camt.054: no ref → EndToEndId NOTPROVIDED", () => {
  const xml = camt054({ msgId: "BW-3", createdAt, notifications: [{ id: "ana", account: anaWallet, entries: [{ ...rows[1], ref: "", memo: "" }] }] });
  assert.match(xml, /<EndToEndId>NOTPROVIDED<\/EndToEndId>/);
  assert.ok(wellFormed(xml));
});

test("xmlEscape: markup, quotes and characters XML 1.0 cannot carry", () => {
  assert.equal(xmlEscape(`<a href="x">&'</a>`), "&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;");
  assert.equal(xmlEscape("&lt;"), "&amp;lt;");
  assert.equal(xmlEscape("ok\u0001\u0000￾\uD800!"), "ok����!");
  assert.equal(xmlEscape("tab\tnl\ncr\r é 🧀"), "tab\tnl\ncr\r é 🧀");
  assert.equal(xmlEscape(42), "42");
});

test("camt.054: hostile user text in memo, ref, names and account cannot break out of its element", () => {
  const evil = `</Ustrd></RmtInf><Evil a="1">&amp;'\u0001`;
  const xml = camt054({
    msgId: `M<&>"'`, createdAt,
    notifications: [{ id: `id<"`, account: `acc<&>`, owner: `O</Nm>`, entries: [{ ...rows[1], ref: `REF</Ustrd>&`, memo: evil, debtor: { name: evil, account: `a"b` }, creditor: { name: "<Cdtr>", account: "c&d" } }] }],
  });
  assert.ok(wellFormed(xml), xml);
  assert.doesNotMatch(xml, /<Evil/);
  assert.doesNotMatch(xml, /\u0001/);
  assert.match(xml, /&lt;\/Ustrd&gt;&lt;\/RmtInf&gt;&lt;Evil a=&quot;1&quot;&gt;&amp;amp;&apos;�/);
  assert.match(xml, /<MsgId>M&lt;&amp;&gt;&quot;&apos;<\/MsgId>/);
  assert.match(xml, /<Nm>&lt;Cdtr&gt;<\/Nm>/);
});

test("camt.054: a 280-byte memo is split into 140-character remittance lines, never mid-escape", () => {
  const memo = "&".repeat(150) + "é".repeat(130);
  const xml = camt054({ msgId: "BW-4", createdAt, notifications: [{ id: "ana", account: anaWallet, entries: [{ ...rows[1], memo }] }] });
  assert.ok(wellFormed(xml));
  const lines = [...xml.matchAll(/<Ustrd>([^<]*)<\/Ustrd>/g)].map((m) => m[1]);
  assert.equal(lines[0], "INV-2026-0042");
  const unescaped = lines.slice(1).map((l) => l.replaceAll("&amp;", "&"));
  for (const l of unescaped) assert.ok([...l].length <= 140, `${[...l].length}`);
  assert.equal(unescaped.join(""), memo);
  const rf = camt054({ msgId: "BW-5", createdAt, notifications: [{ id: "ana", account: anaWallet, entries: [{ ...rows[0], memo }] }] });
  const addl = [...rf.matchAll(/<AddtlRmtInf>([^<]*)<\/AddtlRmtInf>/g)].map((m) => m[1].replaceAll("&amp;", "&"));
  assert.ok(addl.length >= 2 && addl.length <= 3);
  assert.equal(addl.join(""), memo);
});

test("camtEntry: names only from a valid sealed Travel Rule record, otherwise NOTPROVIDED", () => {
  const accountOf = (who) => ({ ana: anaWallet, ben: benWallet })[who] ?? who;
  const tr = travelRule({ originator: { ...PROFILES.ana, account: anaWallet }, beneficiary: { ...PROFILES.ben, account: benWallet } });
  const base = { seq: 5, amount: "750000", ref: "RF73INV20260042", memo: "m", l2Tx: "ab".repeat(32), payer: "ana", payee: "ben", kind: "transfer" };
  let e = camtEntry({ ...base, tr, stage: "final" }, accountOf);
  assert.deepEqual(e.debtor, { name: "Ana Alpenrose", account: anaWallet });
  assert.deepEqual(e.creditor, { name: "Ben's Fromagerie GmbH", account: benWallet });
  assert.equal(e.status, "BOOK");
  e = camtEntry({ ...base, stage: "in batch" }, accountOf); // no sealed record: no names from anywhere else
  assert.deepEqual(e.debtor, { name: "NOTPROVIDED", account: anaWallet });
  assert.deepEqual(e.creditor, { name: "NOTPROVIDED", account: benWallet });
  assert.equal(e.status, "PDNG");
  assert.equal(camtEntry({ ...base, stage: "withdrawn" }, accountOf).status, "BOOK");
  assert.equal(camtEntry({ ...base, stage: "posted" }, accountOf).status, "PDNG");
  const forged = structuredClone(tr); forged.o.f = "x".repeat(NAME_MAX + 1);
  e = camtEntry({ ...base, tr: forged, stage: "final" }, accountOf); // a record that fails re-validation is not exported
  assert.equal(e.debtor.name, "NOTPROVIDED");
  assert.equal(e.creditor.name, "NOTPROVIDED");
  const xml = camt054({ msgId: "BW-6", createdAt, notifications: [{ id: "ana", account: anaWallet, entries: [camtEntry({ ...base, stage: "final" }, accountOf)] }] });
  assert.equal([...xml.matchAll(/<Nm>NOTPROVIDED<\/Nm>/g)].length, 2);
  assert.doesNotMatch(xml, /Alpenrose|Fromagerie/);
});

test("auditArgs: --iso20022 takes only '-' or a .xml path; numbers stay the inbox range", () => {
  assert.deepEqual(auditArgs([]), { range: [], iso: undefined });
  assert.deepEqual(auditArgs(["--iso20022"]), { range: [], iso: true });
  assert.deepEqual(auditArgs(["--iso20022", "0", "22"]), { range: ["0", "22"], iso: true });
  assert.deepEqual(auditArgs(["0", "--iso20022", "22"]), { range: ["0", "22"], iso: true });
  assert.deepEqual(auditArgs(["--iso20022", "-"]), { range: [], iso: "-" });
  assert.deepEqual(auditArgs(["--iso20022", "-", "3", "9"]), { range: ["3", "9"], iso: "-" });
  assert.deepEqual(auditArgs(["3", "9", "--iso20022", "out/camt.xml"]), { range: ["3", "9"], iso: "out/camt.xml" });
  assert.deepEqual(auditArgs(["--iso20022", "report.XML"]), { range: [], iso: "report.XML" });
});

// ---------- CLI: the ref is checked before anything is sent ----------

test("bergwacht pay refuses an RF ref with a bad check digit before touching keys or the chain", () => {
  const dir = mkdtempSync(join(tmpdir(), "bw-compliance-"));
  const run = (ref) => spawnSync(process.execPath, [join(ROOT, "bin/bergwacht.mjs"), "pay", "ana", "ben", "0.1", "--ref", ref], {
    encoding: "utf8", env: { ...process.env, BERGWACHT_DIR: dir, BERGWACHT_ROLLUP: "bergwacht-offline-test", NO_COLOR: "1" }, timeout: 20_000,
  });
  const bad = run("RF19539007547034");
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /RF19539007547034.*check digit/);
  const good = run("RF18539007547034");
  assert.equal(good.status, 1); // no accounts in the empty dir: it fails later, at the keys
  assert.doesNotMatch(good.stderr, /check digit/);
  assert.match(good.stderr, /no ana account yet/);
});

test("bergwacht rf makes an RF reference from an invoice number, offline", () => {
  const r = spawnSync(process.execPath, [join(ROOT, "bin/bergwacht.mjs"), "rf", "INV-2026-0042"], { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /RF73INV20260042/);
  assert.match(r.stdout, /RF73 INV2 0260 042/);
});
