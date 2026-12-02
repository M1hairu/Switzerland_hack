// pain.001.001.09 subset (#78): one CdtTrfTxInf becomes a pay intent.
// No XML library. Hostile markup is refused before it can change the intent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePain001 } from "../src/pain001.mjs";

const MAX = 64 * 1024;

function tx(id = "E2E-78", amount = "1.25", creditor = "Ben's Fromagerie GmbH", ccy = "QOR") {
  return `<CdtTrfTxInf>
      <PmtId><EndToEndId>${id}</EndToEndId></PmtId>
      <Amt><InstdAmt Ccy="${ccy}">${amount}</InstdAmt></Amt>
      <Cdtr><Nm>${creditor}</Nm></Cdtr>
    </CdtTrfTxInf>`;
}

function doc({ debtor = "Ana Alpenrose", txs, extra = "", head = "", tail = "", payments } = {}) {
  const body = txs ?? tx();
  const pmt = payments ?? `<PmtInf>
      <PmtInfId>PMT-78</PmtInfId>
      <PmtMtd>TRF</PmtMtd>
      <Dbtr><Nm>${debtor}</Nm></Dbtr>
      ${body}
      ${extra}
    </PmtInf>`;
  return `${head}<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09">
  <CstmrCdtTrfInitn>
    <GrpHdr>
      <MsgId>MSG-78</MsgId>
      <CreDtTm>2026-12-02T00:00:00Z</CreDtTm>
      <NbOfTxs>1</NbOfTxs>
      <InitgPty><Nm>Initiating Party</Nm></InitgPty>
    </GrpHdr>
    ${pmt}
  </CstmrCdtTrfInitn>
</Document>${tail}`;
}

test("one CdtTrfTxInf is a pay intent; the initiating party is not the debtor", () => {
  assert.deepEqual(parsePain001(doc()), {
    endToEndId: "E2E-78",
    amountUqor: 1_250_000n,
    debtorName: "Ana Alpenrose",
    creditorName: "Ben's Fromagerie GmbH",
  });
  assert.equal(typeof parsePain001(doc()).amountUqor, "bigint");
});

test("QOR decimal uses a scale of 6; extra fraction digits, zero, a sign and another currency are refused", () => {
  const cases = [
    ["2", 2_000_000n],
    ["10.5", 10_500_000n],
    ["10.50", 10_500_000n],
    ["0.000001", 1n],
    ["0001.2", 1_200_000n],
    ["1.234567", 1_234_567n],
    ["18446744073709.551615", 18_446_744_073_709_551_615n],
  ];
  for (const [amount, uqor] of cases) {
    assert.equal(parsePain001(doc({ txs: tx("E2E-78", amount) })).amountUqor, uqor, amount);
  }
  assert.throws(() => parsePain001(doc({ txs: tx("E2E-78", "1.2345678") })), /amount/);
  assert.throws(() => parsePain001(doc({ txs: tx("E2E-78", "0") })), /positive|amount/);
  assert.throws(() => parsePain001(doc({ txs: tx("E2E-78", "0.000000") })), /positive|amount/);
  assert.throws(() => parsePain001(doc({ txs: tx("E2E-78", "-1.00") })), /amount/);
  assert.throws(() => parsePain001(doc({ txs: tx("E2E-78", ".5") })), /amount/);
  assert.throws(() => parsePain001(doc({ txs: tx("E2E-78", "1.25", "Ben", "CHF") })), /QOR/);
});

test("predefined entities decode once and never become a second transaction", () => {
  assert.equal(parsePain001(doc({ debtor: "A &amp; B" })).debtorName, "A & B");
  assert.equal(parsePain001(doc({ debtor: "A &amp;amp; B" })).debtorName, "A &amp; B");
  const smuggled = parsePain001(doc({
    debtor: "&#66;en",
    txs: tx("E2E-78", "1.25", "Bob &lt;CdtTrfTxInf&gt; Eve"),
  }));
  assert.equal(smuggled.debtorName, "Ben");
  assert.equal(smuggled.creditorName, "Bob <CdtTrfTxInf> Eve");
  assert.equal(smuggled.endToEndId, "E2E-78");
  assert.throws(() => parsePain001(doc({ debtor: "Ana &xxe; Rose" })), /entity/i);
  assert.throws(() => parsePain001(doc({ debtor: "A&#0;B" })), /character|entity/i);
});

test("a second CdtTrfTxInf is refused; one hidden in a comment is not a transaction", () => {
  assert.throws(() => parsePain001(doc({ extra: tx("E2E-2", "9.00", "Mallory") })), /second transaction/);
  assert.throws(() => parsePain001(doc({ extra: "<CdtTrfTxInf />" })), /second transaction/);
  const inHeader = doc().replace("<NbOfTxs>1</NbOfTxs>", `<NbOfTxs>1</NbOfTxs>${tx("E2E-HIDDEN", "4", "Mallory")}`);
  assert.throws(() => parsePain001(inHeader), /second transaction/);
  const onlyInHeader = doc({ txs: "" }).replace("<NbOfTxs>1</NbOfTxs>", `<NbOfTxs>1</NbOfTxs>${tx("E2E-78", "1.25")}`);
  assert.throws(() => parsePain001(onlyInHeader), /CdtTrfTxInf/);
  assert.throws(() => parsePain001(doc({ txs: "" })), /CdtTrfTxInf/);
  const commented = parsePain001(doc({
    extra: `<!-- <CdtTrfTxInf><PmtId><EndToEndId>HIDDEN</EndToEndId></PmtId><Amt><InstdAmt Ccy="QOR">9</InstdAmt></Amt><Cdtr><Nm>Mallory</Nm></Cdtr></CdtTrfTxInf> -->`,
  }));
  assert.equal(commented.endToEndId, "E2E-78");
  assert.equal(commented.amountUqor, 1_250_000n);
  assert.equal(commented.creditorName, "Ben's Fromagerie GmbH");
  const secondPayment = doc().replace(
    "</CstmrCdtTrfInitn>",
    "<PmtInf><PmtInfId>P2</PmtInfId></PmtInf></CstmrCdtTrfInitn>",
  );
  assert.throws(() => parsePain001(secondPayment), /payment/);
});

test("missing Amt, an amount outside Amt, and a namespaced document", () => {
  const bare = `<CdtTrfTxInf><PmtId><EndToEndId>E2E-78</EndToEndId></PmtId><Cdtr><Nm>Ben</Nm></Cdtr></CdtTrfTxInf>`;
  assert.throws(() => parsePain001(doc({ txs: bare })), /missing Amt/);
  const loose = `<CdtTrfTxInf><PmtId><EndToEndId>E2E-78</EndToEndId></PmtId><InstdAmt Ccy="QOR">1.25</InstdAmt><Cdtr><Nm>Ben</Nm></Cdtr></CdtTrfTxInf>`;
  assert.throws(() => parsePain001(doc({ txs: loose })), /missing Amt/);
  const emptyAmt = `<CdtTrfTxInf><PmtId><EndToEndId>E2E-78</EndToEndId></PmtId><Amt></Amt><Cdtr><Nm>Ben</Nm></Cdtr></CdtTrfTxInf>`;
  assert.throws(() => parsePain001(doc({ txs: emptyAmt })), /missing Amt/);
  const twoAmt = `<CdtTrfTxInf><PmtId><EndToEndId>E2E-78</EndToEndId></PmtId><Amt><InstdAmt Ccy="QOR">1</InstdAmt></Amt><Amt><InstdAmt Ccy="QOR">2</InstdAmt></Amt><Cdtr><Nm>Ben</Nm></Cdtr></CdtTrfTxInf>`;
  assert.throws(() => parsePain001(doc({ txs: twoAmt })), /missing Amt/);

  const prefixed = `<?xml version="1.0"?>
<ns:Document xmlns:ns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09">
  <ns:CstmrCdtTrfInitn>
    <ns:PmtInf>
      <ns:Dbtr><ns:Nm>Ana Alpenrose</ns:Nm></ns:Dbtr>
      <ns:CdtTrfTxInf>
        <ns:PmtId><ns:EndToEndId>E2E-NS</ns:EndToEndId></ns:PmtId>
        <ns:Amt><ns:InstdAmt Ccy="QOR">3</ns:InstdAmt></ns:Amt>
        <ns:Cdtr><ns:Nm>Ben</ns:Nm></ns:Cdtr>
      </ns:CdtTrfTxInf>
    </ns:PmtInf>
  </ns:CstmrCdtTrfInitn>
</ns:Document>`;
  assert.deepEqual(parsePain001(prefixed), {
    endToEndId: "E2E-NS",
    amountUqor: 3_000_000n,
    debtorName: "Ana Alpenrose",
    creditorName: "Ben",
  });
});

test("DOCTYPE and ENTITY declarations are refused; those words in text are not", () => {
  const xxe = `<!DOCTYPE Document [<!ENTITY xxe SYSTEM "file:///etc/passwd"><!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;">]>`;
  assert.throws(() => parsePain001(doc({ head: xxe })), /DOCTYPE/);
  assert.throws(() => parsePain001(doc({ head: "<!doctype note [<!entity x 'y'>]>" })), /DOCTYPE/);
  assert.throws(() => parsePain001(doc({ head: '<!ENTITY lol "lol">' })), /ENTITY/);
  assert.throws(() => parsePain001(doc({ head: "<!entity x 'y'>" })), /ENTITY/);
  assert.throws(() => parsePain001(doc({ debtor: "<![CDATA[Ana]]>" })), /declaration/);
  const named = parsePain001(doc({
    debtor: "DOCTYPE Desk",
    txs: tx("E2E-ENTITY", "1.00", "ENTITY Holdings"),
    tail: `<!-- <!DOCTYPE Document> <!ENTITY xxe SYSTEM "file:///etc/passwd"> -->`,
  }));
  assert.equal(named.debtorName, "DOCTYPE Desk");
  assert.equal(named.creditorName, "ENTITY Holdings");
  assert.equal(named.endToEndId, "E2E-ENTITY");
});

test("input is capped at 64 KiB of UTF-8", () => {
  const base = doc();
  const room = MAX - Buffer.byteLength(base, "utf8");
  assert.ok(room > 8);
  const exact = `${base}<!--${"x".repeat(room - 7)}-->`;
  assert.equal(Buffer.byteLength(exact, "utf8"), MAX);
  assert.equal(parsePain001(exact).endToEndId, "E2E-78");
  const over = `${exact} `;
  assert.equal(Buffer.byteLength(over, "utf8"), MAX + 1);
  assert.throws(() => parsePain001(over), /65536|64 KiB/);
  const wide = `${base}<!--${"é".repeat(40_000)}-->`;
  assert.ok(wide.length < MAX, "character length stays under the cap");
  assert.ok(Buffer.byteLength(wide, "utf8") > MAX);
  assert.throws(() => parsePain001(wide), /65536|64 KiB/);
});

test("ids and names have ISO lengths; the tree must be the pain.001 shape", () => {
  assert.equal(parsePain001(doc({ txs: tx("E".repeat(35)) })).endToEndId, "E".repeat(35));
  assert.throws(() => parsePain001(doc({ txs: tx("E".repeat(36)) })), /EndToEndId/);
  assert.throws(() => parsePain001(doc({ txs: tx("") })), /EndToEndId/);
  const noId = `<CdtTrfTxInf><Amt><InstdAmt Ccy="QOR">1</InstdAmt></Amt><Cdtr><Nm>Ben</Nm></Cdtr></CdtTrfTxInf>`;
  assert.throws(() => parsePain001(doc({ txs: noId })), /EndToEndId/);
  assert.equal(parsePain001(doc({ debtor: "N".repeat(140) })).debtorName, "N".repeat(140));
  assert.equal(parsePain001(doc({ debtor: "🧀".repeat(71) })).debtorName, "🧀".repeat(71));
  assert.throws(() => parsePain001(doc({ debtor: "N".repeat(141) })), /Dbtr|name/);
  assert.throws(() => parsePain001(doc({ debtor: "🧀".repeat(141) })), /Dbtr|name/);
  assert.throws(() => parsePain001(doc({ txs: tx("E2E-78", "1.25", "") })), /Cdtr|name/);
  assert.throws(() => parsePain001(doc().replace("<Dbtr><Nm>Ana Alpenrose</Nm></Dbtr>", "")), /Dbtr/);
  assert.throws(() => parsePain001('<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09"></Document>'), /CstmrCdtTrfInitn|payment|CdtTrfTxInf/);
  assert.throws(() => parsePain001(doc().replace("</Document>", "</Doc>")), /end tag|mismatch/);
  assert.throws(() => parsePain001(`<?evil a="b"?>${doc()}`), /processing instruction/);
  assert.throws(() => parsePain001(doc().replace(
    'xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09"',
    "xmlns=urn:iso",
  )), /attribute/);
  assert.throws(() => parsePain001(doc({
    txs: tx().replace('<InstdAmt Ccy="QOR">', '<InstdAmt Ccy="CHF" Ccy="QOR">'),
  })), /attribute/);
  assert.equal(parsePain001(`\uFEFF${doc()}`).endToEndId, "E2E-78");
  assert.equal(parsePain001(doc().replace("<InstdAmt Ccy=\"QOR\">", "<InstdAmt\r\n Ccy=\"QOR\">")).amountUqor, 1_250_000n);
  assert.throws(() => parsePain001(doc({ debtor: `<w>${"<x>".repeat(40)}y${"</x>".repeat(40)}</w>` })), /depth/);
  assert.throws(() => parsePain001(doc({ debtor: "Ana<x/>Rose" })), /Dbtr|name/);
  assert.throws(() => parsePain001(doc({ debtor: "Ana\u0000Rose" })), /character/);
  assert.throws(() => parsePain001(123), /string/);
  assert.throws(() => parsePain001(`${doc()}<!--`), /comment/);
});

test("review FIX: only the pain.001.001.09 namespace, amounts up to 2^64-1, EndToEndId up to 35 UTF-8 bytes", () => {
  const ns09 = 'xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09"';
  assert.throws(() => parsePain001(doc().replace(ns09, 'xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.03"')), /namespace/);
  assert.throws(() => parsePain001(doc().replace(ns09, 'xmlns="urn:iso:std:iso:20022:tech:xsd:pacs.008.001.08"')), /namespace/);
  assert.throws(() => parsePain001(doc().replace(` ${ns09}`, "")), /namespace/);
  assert.throws(() => parsePain001(doc().replace(ns09, 'xmlns:x="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09"')), /namespace/);

  const max = 0xFFFFFFFFFFFFFFFFn;
  const maxQor = `${max / 1_000_000n}.${String(max % 1_000_000n).padStart(6, "0")}`;
  assert.equal(parsePain001(doc({ txs: tx("E2E-78", maxQor) })).amountUqor, max);
  const overQor = `${(max + 1n) / 1_000_000n}.${String((max + 1n) % 1_000_000n).padStart(6, "0")}`;
  assert.throws(() => parsePain001(doc({ txs: tx("E2E-78", overQor) })), /amount/);
  assert.throws(() => parsePain001(doc({ txs: tx("E2E-78", "9".repeat(26)) })), /amount/);

  assert.equal(parsePain001(doc({ txs: tx("a".repeat(35)) })).endToEndId, "a".repeat(35));
  assert.equal(parsePain001(doc({ txs: tx("ü".repeat(17)) })).endToEndId, "ü".repeat(17));
  assert.throws(() => parsePain001(doc({ txs: tx("ü".repeat(18)) })), /EndToEndId/);
  assert.throws(() => parsePain001(doc({ txs: tx("ü".repeat(35)) })), /EndToEndId/);
});
