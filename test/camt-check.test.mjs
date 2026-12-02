// Structural camt.054 check (#77): the BkToCstmrDbtCdtNtfctn skeleton, not an ISO XSD.
import { test } from "node:test";
import assert from "node:assert/strict";
import { camt054 } from "../src/compliance.mjs";
import { checkCamt054 } from "../src/camt-check.mjs";

const createdAt = "2026-12-02T12:00:00Z";
const ana = "qor1ana";
const ben = "qor1ben";

/** The good fixture is real camt.054 output, not a hand-copied skeleton. */
function goodXml() {
  return camt054({
    msgId: "BW-77",
    createdAt,
    notifications: [
      {
        id: "ana",
        account: ana,
        owner: "Ana Alpenrose",
        entries: [{
          seq: 7,
          amount: "500000",
          ref: "RF18539007547034",
          memo: "12 × Gruyère",
          l2Tx: "ab".repeat(32),
          status: "BOOK",
          debtor: { name: "Ana Alpenrose", account: ana },
          creditor: { name: "Ben", account: ben },
        }],
      },
      {
        id: "ben",
        account: ben,
        entries: [{
          seq: 9,
          amount: "1250000",
          ref: "INV-2026-0042",
          memo: "",
          l2Tx: "cd".repeat(32),
          status: "PDNG",
          debtor: { name: "Ben", account: ben },
          creditor: { name: "Ana Alpenrose", account: ana },
        }],
      },
    ],
  });
}

/** Drop every element with this local name (namespaces included). Non-nested names only. */
function strip(xml, local) {
  const re = new RegExp(`<(?:[A-Za-z_][\\w.-]*:)?${local}\\b[^>]*>[\\s\\S]*?</(?:[A-Za-z_][\\w.-]*:)?${local}>`, "g");
  return xml.replace(re, "");
}

function doc(inner, { root = "Document", ns = true } = {}) {
  const xmlns = ns ? ` xmlns="urn:iso:std:iso:20022:tech:xsd:camt.054.001.08"` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>\n<${root}${xmlns}>\n${inner}\n</${root}>\n`;
}

const amt = `      <Amt Ccy="QOR">1</Amt>\n`;
const ind = `      <CdtDbtInd>CRDT</CdtDbtInd>\n`;
/** One Ntfctn whose Ntry bodies are direct children of that notification. */
const ntfctn = (bodies) => `  <Ntfctn>\n${bodies.map((b) => `    <Ntry>\n${b}    </Ntry>\n`).join("")}  </Ntfctn>`;
const body = (inner) => `  <BkToCstmrDbtCdtNtfctn>\n${inner}  </BkToCstmrDbtCdtNtfctn>`;
const skeleton = body(ntfctn([`${amt}${ind}`]));

test("camt054() output has the required element tree", () => {
  const xml = goodXml();
  assert.match(xml, /<Document\b/);
  assert.deepEqual(checkCamt054(xml), { ok: true, missing: [] });
});

test("namespaces, comments, processing instructions and single-quoted attributes are ignored", () => {
  const prefixed = goodXml().replace(/<(\/?)([A-Za-z])/g, "<$1camt:$2");
  assert.match(prefixed, /<camt:Document\b/);
  assert.deepEqual(checkCamt054(prefixed), { ok: true, missing: [] });

  const commented = goodXml().replace(
    "<BkToCstmrDbtCdtNtfctn>",
    "<!-- <Ntfctn><Ntry><Amt>1</Amt><CdtDbtInd>CRDT</CdtDbtInd></Ntry></Ntfctn> -->\n<?bw note=\"<Amt/>\"?>\n  <BkToCstmrDbtCdtNtfctn>",
  );
  assert.deepEqual(checkCamt054(commented), { ok: true, missing: [] });

  const quoted = doc(skeleton.replace(/"/g, "'"));
  assert.match(quoted, /<Amt Ccy='QOR'>/);
  assert.deepEqual(checkCamt054(quoted), { ok: true, missing: [] });
});

test("GrpHdr, currency and indicator text are not required; an empty element still counts", () => {
  const bare = doc(body(ntfctn(["      <Amt></Amt>\n      <CdtDbtInd>XXX</CdtDbtInd>\n"])));
  assert.doesNotMatch(bare, /<GrpHdr>/);
  assert.deepEqual(checkCamt054(bare), { ok: true, missing: [] });
  const empty = doc(body(ntfctn(['      <Amt Ccy="QOR"/>\n      <CdtDbtInd/>\n'])));
  assert.deepEqual(checkCamt054(empty), { ok: true, missing: [] });
});

test("a missing Ntfctn fails, even when Ntry, Amt and CdtDbtInd sit directly under the notification body", () => {
  const gone = strip(goodXml(), "Ntfctn");
  assert.doesNotMatch(gone, /<Ntfctn>/);
  assert.deepEqual(checkCamt054(gone), { ok: false, missing: ["Ntfctn", "Ntry", "Amt", "CdtDbtInd"] });

  const misplaced = doc(`  <BkToCstmrDbtCdtNtfctn>\n    <Ntry>\n${amt}${ind}    </Ntry>\n  </BkToCstmrDbtCdtNtfctn>`);
  assert.deepEqual(checkCamt054(misplaced), { ok: false, missing: ["Ntfctn", "Ntry", "Amt", "CdtDbtInd"] });
});

test("every Ntfctn needs an Ntry; a lowercase lookalike does not count", () => {
  const oneEmpty = doc(body(`${ntfctn([`${amt}${ind}`])}  <Ntfctn><Id>empty</Id></Ntfctn>\n`));
  assert.match(oneEmpty, /<Id>empty<\/Id>/);
  assert.deepEqual(checkCamt054(oneEmpty), { ok: false, missing: ["Ntry"] });

  const lower = doc(skeleton.replace(/(<\/?)Ntfctn\b/g, "$1ntfctn"));
  assert.match(lower, /<ntfctn>/);
  assert.match(lower, /<BkToCstmrDbtCdtNtfctn>/);
  assert.deepEqual(checkCamt054(lower), { ok: false, missing: ["Ntfctn", "Ntry", "Amt", "CdtDbtInd"] });
});

test("a missing Amt fails when the element is absent, only nested, or missing on a later entry", () => {
  const gone = strip(goodXml(), "Amt");
  assert.doesNotMatch(gone, /<Amt[\s>]/);
  assert.deepEqual(checkCamt054(gone), { ok: false, missing: ["Amt"] });

  const nested = doc(body(ntfctn([`      <NtryDtls><TxDtls>\n${amt}      </TxDtls></NtryDtls>\n${ind}`])));
  assert.match(nested, /<Amt /);
  assert.deepEqual(checkCamt054(nested), { ok: false, missing: ["Amt"] });

  const later = doc(body(ntfctn([`${amt}${ind}`, ind])));
  assert.match(later, /<Amt /);
  assert.deepEqual(checkCamt054(later), { ok: false, missing: ["Amt"] });
});

test("a missing CdtDbtInd fails when the element is absent, only nested, or missing on a later entry", () => {
  const gone = strip(goodXml(), "CdtDbtInd");
  assert.doesNotMatch(gone, /<CdtDbtInd[\s>]/);
  assert.deepEqual(checkCamt054(gone), { ok: false, missing: ["CdtDbtInd"] });

  const nested = doc(body(ntfctn([`${amt}      <NtryDtls><TxDtls>\n${ind}      </TxDtls></NtryDtls>\n`])));
  assert.match(nested, /<CdtDbtInd>/);
  assert.deepEqual(checkCamt054(nested), { ok: false, missing: ["CdtDbtInd"] });

  const later = doc(body(ntfctn([`${amt}${ind}`, amt])));
  assert.match(later, /<CdtDbtInd>/);
  assert.deepEqual(checkCamt054(later), { ok: false, missing: ["CdtDbtInd"] });
});

test("Document and BkToCstmrDbtCdtNtfctn are required; names that appear only as text or CDATA do not count", () => {
  const noDoc = `<?xml version="1.0"?>\n${body(ntfctn([`${amt}${ind}`]))}`;
  assert.deepEqual(checkCamt054(noDoc), {
    ok: false,
    missing: ["Document", "BkToCstmrDbtCdtNtfctn", "Ntfctn", "Ntry", "Amt", "CdtDbtInd"],
  });

  const noBody = doc("  <GrpHdr><MsgId>BW-77</MsgId></GrpHdr>");
  assert.deepEqual(checkCamt054(noBody), {
    ok: false,
    missing: ["BkToCstmrDbtCdtNtfctn", "Ntfctn", "Ntry", "Amt", "CdtDbtInd"],
  });

  const text = doc("  <BkToCstmrDbtCdtNtfctn>Ntfctn Ntry Amt CdtDbtInd</BkToCstmrDbtCdtNtfctn>");
  assert.deepEqual(checkCamt054(text), {
    ok: false,
    missing: ["Ntfctn", "Ntry", "Amt", "CdtDbtInd"],
  });

  const cdata = doc("  <BkToCstmrDbtCdtNtfctn><![CDATA[<Ntfctn><Ntry><Amt>1</Amt><CdtDbtInd>CRDT</CdtDbtInd></Ntry></Ntfctn>]]></BkToCstmrDbtCdtNtfctn>");
  assert.deepEqual(checkCamt054(cdata), {
    ok: false,
    missing: ["Ntfctn", "Ntry", "Amt", "CdtDbtInd"],
  });
});

test("a document that is not well-formed is rejected", () => {
  const cases = [
    "",
    "not xml",
    "<Document><BkToCstmrDbtCdtNtfctn><Ntfctn><Ntry><Amt>1</Amt><CdtDbtInd>CRDT",
    goodXml().replace("</Document>", ""),
    "<Document></BkToCstmrDbtCdtNtfctn></Document>",
    "<Document></Document><Document></Document>",
    doc(body(ntfctn(["      <Amt>1 & 2</Amt>\n"]))),
    null,
  ];
  for (const xml of cases) {
    assert.deepEqual(checkCamt054(xml), { ok: false, missing: ["well-formed"] }, String(xml).slice(0, 60));
  }
  assert.deepEqual(checkCamt054(doc(body(ntfctn([`      <Amt>1 &amp; 2</Amt>\n${ind}`])))), {
    ok: true,
    missing: [],
  });
});
