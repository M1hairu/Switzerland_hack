// Structural check for the camt.054 element tree (#77).
// Local names only — a prefix or a default xmlns is ignored. This walks the skeleton
// Document > BkToCstmrDbtCdtNtfctn > Ntfctn > Ntry > Amt / CdtDbtInd. It is not an
// ISO 20022 XSD validation and does not look at currency codes or indicator values.

const WS = new Set([" ", "\t", "\n", "\r"]);
const ENTITY = /^(?:amp|lt|gt|quot|apos|#\d+|#x[0-9A-Fa-f]+)$/;

function isNameStart(c) {
  return c !== undefined && ((c >= "A" && c <= "Z") || (c >= "a" && c <= "z") || c === "_" || c === ":");
}

function isNameChar(c) {
  return isNameStart(c) || (c >= "0" && c <= "9") || c === "." || c === "-";
}

/** `camt:Ntfctn` and `Ntfctn` are the same element for this check. */
function localName(qname) {
  const i = qname.lastIndexOf(":");
  return i < 0 ? qname : qname.slice(i + 1);
}

function childrenNamed(node, local) {
  if (!node) return [];
  return node.children.filter((c) => localName(c.name) === local);
}

/**
 * A small XML 1.0 element walker. Enough for the documents `camt054()` writes
 * (one root, elements, attributes, comments, CDATA, the XML declaration).
 * Returns the root element, or null when the text is not well-formed.
 */
function parseXml(xml) {
  if (typeof xml !== "string") return null;
  const s = xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml;
  const n = s.length;
  let i = 0;

  const skipSpace = () => { while (i < n && WS.has(s[i])) i++; };
  const badAmp = (from, to) => {
    for (let k = from; k < to; k++) {
      if (s[k] !== "&") continue;
      const semi = s.indexOf(";", k);
      if (semi < 0 || semi >= to || !ENTITY.test(s.slice(k + 1, semi))) return true;
      k = semi;
    }
    return false;
  };

  skipSpace();
  if (s.startsWith("<?xml", i)) {
    const end = s.indexOf("?>", i);
    if (end < 0) return null;
    i = end + 2;
  }

  const top = { children: [] };
  const stack = [top];

  while (i < n) {
    if (s[i] !== "<") {
      const j = s.indexOf("<", i);
      const end = j < 0 ? n : j;
      if (stack.length === 1 && s.slice(i, end).trim() !== "") return null;
      if (badAmp(i, end)) return null;
      if (j < 0) break;
      i = j;
    }
    if (s.startsWith("<!--", i)) {
      const end = s.indexOf("-->", i + 4);
      if (end < 0) return null;
      i = end + 3;
      continue;
    }
    if (s.startsWith("<![CDATA[", i)) {
      const end = s.indexOf("]]>", i + 9);
      if (end < 0) return null;
      i = end + 3;
      continue;
    }
    if (s.startsWith("<?", i)) {
      const end = s.indexOf("?>", i + 2);
      if (end < 0) return null;
      i = end + 2;
      continue;
    }
    if (s.startsWith("</", i)) {
      i += 2;
      const name = readName();
      if (name == null) return null;
      skipSpace();
      if (s[i] !== ">") return null;
      i++;
      const open = stack.pop();
      if (!open || open === top || open.name !== name) return null;
      continue;
    }
    if (s.startsWith("<!", i)) return null;
    if (s[i] !== "<") return null;
    i++;
    const name = readName();
    if (name == null) return null;
    if (!readAttrs()) return null;
    const empty = s[i] === "/";
    if (empty) i++;
    if (s[i] !== ">") return null;
    i++;
    if (stack.length === 1 && top.children.length >= 1) return null;
    const node = { name, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!empty) stack.push(node);
  }

  if (stack.length !== 1 || top.children.length !== 1) return null;
  return top.children[0];

  function readName() {
    if (!isNameStart(s[i])) return null;
    const start = i;
    i++;
    while (isNameChar(s[i])) i++;
    return s.slice(start, i);
  }

  function readAttrs() {
    for (;;) {
      skipSpace();
      if (i >= n || s[i] === ">" || s[i] === "/") return true;
      if (readName() == null) return false;
      skipSpace();
      if (s[i] !== "=") return false;
      i++;
      skipSpace();
      const q = s[i];
      if (q !== '"' && q !== "'") return false;
      i++;
      const from = i;
      while (i < n && s[i] !== q) {
        if (s[i] === "<") return false;
        if (s[i] === "&") {
          const semi = s.indexOf(";", i);
          const quote = s.indexOf(q, i);
          // The entity has to end before the closing quote; a later ';' is not this attribute.
          if (semi < 0 || quote < 0 || semi > quote || !ENTITY.test(s.slice(i + 1, semi))) return false;
          i = semi + 1;
          continue;
        }
        i++;
      }
      if (s[i] !== q) return false;
      if (badAmp(from, i)) return false;
      i++;
    }
  }
}

/**
 * @param {string} xml  a camt.054 document, usually the string from `camt054()`
 * @returns {{ ok: boolean, missing: string[] }}
 *   `missing` lists required local names that are absent from their place in the tree.
 *   A document that is not well-formed is `{ ok: false, missing: ["well-formed"] }`.
 */
export function checkCamt054(xml) {
  const root = parseXml(xml);
  if (!root) return { ok: false, missing: ["well-formed"] };

  const missing = [];
  const doc = localName(root.name) === "Document" ? root : null;
  if (!doc) missing.push("Document");

  const bodies = childrenNamed(doc, "BkToCstmrDbtCdtNtfctn");
  if (bodies.length === 0) missing.push("BkToCstmrDbtCdtNtfctn");

  const notes = bodies.flatMap((b) => childrenNamed(b, "Ntfctn"));
  if (notes.length === 0) missing.push("Ntfctn");

  const entries = [];
  let ntryOk = notes.length > 0;
  for (const note of notes) {
    const rows = childrenNamed(note, "Ntry");
    if (rows.length === 0) ntryOk = false;
    entries.push(...rows);
  }
  if (!ntryOk) missing.push("Ntry");

  const lacks = (local) => entries.length === 0 || entries.some((e) => childrenNamed(e, local).length === 0);
  if (lacks("Amt")) missing.push("Amt");
  if (lacks("CdtDbtInd")) missing.push("CdtDbtInd");

  return { ok: missing.length === 0, missing };
}
