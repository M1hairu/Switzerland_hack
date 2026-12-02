// A strict scan of one ISO 20022 pain.001.001.09 customer credit transfer.
// No XML library: declarations, unknown entities and a second CdtTrfTxInf are refused.
// Amounts are QOR decimals converted at a scale of 6 (1 QOR = 1_000_000 uqor).

const MAX_BYTES = 64 * 1024;
const MAX_DEPTH = 32;
const SCALE = 1_000_000n;
const PREDEFINED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const PAIN001_NS = "urn:iso:std:iso:20022:tech:xsd:pain.001.001.09";
const UINT64_MAX = 0xFFFFFFFFFFFFFFFFn;
const REF_MAX = 35; // EndToEndId is Max35Text; the downstream ref limit (src/compliance.mjs REF_MAX) is 35 bytes

function xmlChar(cp) {
  return cp === 0x9 || cp === 0xA || cp === 0xD
    || (cp >= 0x20 && cp <= 0xD7FF)
    || (cp >= 0xE000 && cp <= 0xFFFD)
    || (cp >= 0x10000 && cp <= 0x10FFFF);
}

function decodeText(raw) {
  let out = "";
  for (let j = 0; j < raw.length; j++) {
    if (raw[j] !== "&") { out += raw[j]; continue; }
    const semi = raw.indexOf(";", j + 1);
    const body = semi < 0 ? "" : raw.slice(j + 1, semi);
    if (semi < 0 || body.length === 0 || body.length > 32) throw new Error("pain.001: entity expansion refused");
    if (body[0] === "#") {
      const hex = body[1] === "x" || body[1] === "X";
      if (hex ? !/^#[xX][0-9A-Fa-f]{1,6}$/.test(body) : !/^#[0-9]{1,7}$/.test(body)) {
        throw new Error("pain.001: entity expansion refused");
      }
      const cp = hex ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      if (!xmlChar(cp)) throw new Error("pain.001: character refused");
      out += String.fromCodePoint(cp);
      j = semi;
      continue;
    }
    if (!Object.hasOwn(PREDEFINED, body)) throw new Error("pain.001: entity expansion refused");
    out += PREDEFINED[body];
    j = semi;
  }
  return out;
}

function decimalToUqor(raw) {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(raw);
  if (!m) throw new Error("pain.001: amount refused");
  const frac = (m[2] ?? "").padEnd(6, "0");
  const v = BigInt(m[1]) * SCALE + BigInt(frac);
  if (v <= 0n) throw new Error("pain.001: amount must be positive");
  if (v > UINT64_MAX) throw new Error("pain.001: amount exceeds uint64");
  return v;
}

function localName(name) {
  const cut = name.lastIndexOf(":");
  return cut === -1 ? name : name.slice(cut + 1);
}

function kids(el, local) {
  return el.children.filter((c) => typeof c === "object" && c.local === local);
}

function countLocal(el, local) {
  let n = el.local === local ? 1 : 0;
  for (const c of el.children) if (typeof c === "object") n += countLocal(c, local);
  return n;
}

function leaf(el, label) {
  let s = "";
  for (const c of el.children) {
    if (typeof c !== "string") throw new Error(`pain.001: ${label} refused`);
    s += c;
  }
  return s.trim();
}

function party(parent, role) {
  const list = kids(parent, role);
  if (list.length !== 1) throw new Error(`pain.001: expected one ${role}`);
  const names = kids(list[0], "Nm");
  if (names.length !== 1) throw new Error(`pain.001: ${role} name refused`);
  const name = leaf(names[0], `${role} name`);
  if (name.length === 0 || [...name].length > 140) throw new Error(`pain.001: ${role} name refused`);
  return name;
}

function parseDocument(xml) {
  let i = xml.charCodeAt(0) === 0xFEFF ? 1 : 0;
  const n = xml.length;
  const space = (c) => c === " " || c === "\t" || c === "\n" || c === "\r";
  const skipSpace = () => { while (i < n && space(xml[i])) i++; };
  const starts = (s) => xml.startsWith(s, i);

  function readName() {
    if (!/[A-Za-z_:]/.test(xml[i] ?? "")) throw new Error("pain.001: bad name");
    const start = i;
    i++;
    while (i < n && /[A-Za-z0-9._:-]/.test(xml[i])) i++;
    return xml.slice(start, i);
  }

  function readText() {
    const start = i;
    while (i < n && xml[i] !== "<") i++;
    return decodeText(xml.slice(start, i));
  }

  function parseMarkup(depth) {
    if (starts("<?")) {
      const end = xml.indexOf("?>", i + 2);
      if (end < 0) throw new Error("pain.001: processing instruction refused");
      const target = /^([A-Za-z_:][A-Za-z0-9._:-]*)/.exec(xml.slice(i + 2, end));
      i = end + 2;
      if (!target || target[1].toLowerCase() !== "xml") throw new Error("pain.001: processing instruction refused");
      return null;
    }
    if (starts("<!--")) {
      const end = xml.indexOf("-->", i + 4);
      if (end < 0) throw new Error("pain.001: unclosed comment");
      i = end + 3;
      return null;
    }
    if (starts("<!")) {
      const head = xml.slice(i, i + 10).toUpperCase();
      if (head.startsWith("<!DOCTYPE")) throw new Error("pain.001: DOCTYPE refused");
      if (head.startsWith("<!ENTITY")) throw new Error("pain.001: ENTITY refused");
      throw new Error("pain.001: declaration refused");
    }
    if (depth > MAX_DEPTH) throw new Error("pain.001: depth refused");
    if (xml[i] !== "<") throw new Error("pain.001: bad markup");
    i++;
    const name = readName();
    const attrs = {};
    while (true) {
      skipSpace();
      if (i >= n) throw new Error("pain.001: unclosed element");
      if (starts("/>")) {
        i += 2;
        return { name, local: localName(name), attrs, children: [] };
      }
      if (xml[i] === ">") { i++; break; }
      const attr = readName();
      skipSpace();
      if (xml[i] !== "=") throw new Error("pain.001: attribute refused");
      i++;
      skipSpace();
      const q = xml[i];
      if (q !== '"' && q !== "'") throw new Error("pain.001: attribute refused");
      i++;
      const from = i;
      while (i < n && xml[i] !== q) {
        if (xml[i] === "<") throw new Error("pain.001: attribute refused");
        i++;
      }
      if (i >= n) throw new Error("pain.001: attribute refused");
      const value = decodeText(xml.slice(from, i));
      i++;
      if (Object.hasOwn(attrs, attr)) throw new Error("pain.001: attribute refused");
      attrs[attr] = value;
    }
    const children = [];
    while (i < n) {
      if (starts("</")) {
        i += 2;
        const endName = readName();
        skipSpace();
        if (xml[i] !== ">") throw new Error("pain.001: mismatched end tag");
        i++;
        if (endName !== name) throw new Error("pain.001: mismatched end tag");
        return { name, local: localName(name), attrs, children };
      }
      if (xml[i] === "<") {
        const child = parseMarkup(depth + 1);
        if (child) children.push(child);
        continue;
      }
      children.push(readText());
    }
    throw new Error("pain.001: unclosed element");
  }

  skipSpace();
  let root = null;
  let xmlDecl = false;
  while (i < n) {
    skipSpace();
    if (i >= n) break;
    if (xml[i] !== "<") throw new Error("pain.001: text outside document");
    if (starts("<?")) {
      if (root || xmlDecl) throw new Error("pain.001: processing instruction refused");
      parseMarkup(1);
      xmlDecl = true;
      continue;
    }
    const el = parseMarkup(1);
    if (!el) continue;
    if (root) throw new Error("pain.001: extra root");
    root = el;
  }
  if (!root || root.local !== "Document") throw new Error("pain.001: root must be Document");
  const cut = root.name.lastIndexOf(":");
  const nsAttr = cut === -1 ? "xmlns" : `xmlns:${root.name.slice(0, cut)}`;
  if (root.attrs[nsAttr] !== PAIN001_NS) throw new Error("pain.001: namespace must be pain.001.001.09");
  return root;
}

function intent(root) {
  if (countLocal(root, "CdtTrfTxInf") > 1) throw new Error("pain.001: second transaction refused");
  const initn = kids(root, "CstmrCdtTrfInitn");
  if (initn.length !== 1) throw new Error("pain.001: expected one CstmrCdtTrfInitn");
  const payments = kids(initn[0], "PmtInf");
  if (payments.length !== 1) throw new Error("pain.001: expected one payment");
  const txs = kids(payments[0], "CdtTrfTxInf");
  if (txs.length !== 1) throw new Error("pain.001: expected one CdtTrfTxInf");
  const tx = txs[0];

  const amts = kids(tx, "Amt");
  if (amts.length !== 1) throw new Error("pain.001: missing Amt");
  const instd = kids(amts[0], "InstdAmt");
  if (instd.length !== 1) throw new Error("pain.001: missing Amt");
  if (instd[0].attrs.Ccy !== "QOR") throw new Error("pain.001: amount currency must be QOR");
  const amountUqor = decimalToUqor(leaf(instd[0], "amount"));

  const ids = kids(tx, "PmtId");
  if (ids.length !== 1) throw new Error("pain.001: expected one EndToEndId");
  const e2e = kids(ids[0], "EndToEndId");
  if (e2e.length !== 1) throw new Error("pain.001: expected one EndToEndId");
  const endToEndId = leaf(e2e[0], "EndToEndId");
  if (endToEndId.length === 0 || Buffer.byteLength(endToEndId) > REF_MAX) throw new Error("pain.001: EndToEndId refused");

  return {
    endToEndId,
    amountUqor,
    debtorName: party(payments[0], "Dbtr"),
    creditorName: party(tx, "Cdtr"),
  };
}

/**
 * One pain.001.001.09 payment, one CdtTrfTxInf, into a pay intent.
 * Refuses a second transaction, a missing Amt, DOCTYPE, ENTITY and unknown entities.
 * Input cap: 64 KiB of UTF-8.
 * @param {string} input
 * @returns {{ endToEndId: string, amountUqor: bigint, debtorName: string, creditorName: string }}
 */
export function parsePain001(input) {
  if (typeof input !== "string") throw new Error("pain.001 must be a string");
  const bytes = Buffer.byteLength(input, "utf8");
  if (bytes > MAX_BYTES) throw new Error(`pain.001 is ${bytes} bytes; cap is 64 KiB (65536)`);
  for (const ch of input) {
    if (!xmlChar(ch.codePointAt(0))) throw new Error("pain.001: character refused");
  }
  return intent(parseDocument(input));
}
