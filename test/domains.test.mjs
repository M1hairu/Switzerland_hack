// Every signed payload has a distinct domain prefix, listed in src/domains.mjs.
// The census reads string literals in src/**/*.mjs (not the registry itself).
// A domain literal starts with bergwacht/ or bergwacht-. The signed-message tail
// after "|" or a newline is not part of the prefix, so bergwacht/link/v1|… is
// the prefix bergwacht/link/v1. The config directory name "bergwacht" is not a
// payload domain: it is a prefix of every other literal, so registering it would
// make a prefix-free list impossible.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(root, "src");

const loaded = await import("../src/domains.mjs").then(
  (m) => m,
  (err) => {
    if (err?.code !== "ERR_MODULE_NOT_FOUND") throw err;
    return null;
  },
);
const DOMAINS = loaded?.DOMAINS;

const NON_VALUE = new Set([
  "return", "throw", "case", "else", "do", "void", "typeof", "delete", "await", "new",
  "in", "of", "instanceof", "yield", "if", "while", "for", "switch", "catch", "finally",
  "class", "function", "var", "let", "const", "import", "export", "default", "from", "as",
  "with", "debugger", "extends", "static", "get", "set", "async",
]);

function walk(dir, out = []) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.name.endsWith(".mjs") && ent.name !== "domains.mjs") out.push(p);
  }
  return out;
}

function decodeEscape(src, i) {
  const c = src[i];
  if (c === "n") return { ch: "\n", end: i + 1 };
  if (c === "r") return { ch: "\r", end: i + 1 };
  if (c === "t") return { ch: "\t", end: i + 1 };
  if (c === "b") return { ch: "\b", end: i + 1 };
  if (c === "f") return { ch: "\f", end: i + 1 };
  if (c === "v") return { ch: "\v", end: i + 1 };
  if (c === "0") return { ch: "\0", end: i + 1 };
  if (c === "\\" || c === "'" || c === '"' || c === "`") return { ch: c, end: i + 1 };
  if (c === "\n") return { ch: "", end: i + 1 };
  if (c === "u" && src[i + 1] === "{") {
    const end = src.indexOf("}", i + 2);
    if (end < 0) throw new Error("bad unicode escape");
    return { ch: String.fromCodePoint(Number.parseInt(src.slice(i + 2, end), 16)), end: end + 1 };
  }
  if (c === "u") return { ch: String.fromCharCode(Number.parseInt(src.slice(i + 1, i + 5), 16)), end: i + 5 };
  if (c === "x") return { ch: String.fromCharCode(Number.parseInt(src.slice(i + 1, i + 3), 16)), end: i + 3 };
  return { ch: c ?? "", end: i + 1 };
}

function readQuoted(src, i) {
  const q = src[i];
  let j = i + 1;
  let value = "";
  while (j < src.length) {
    if (src[j] === "\\") {
      const d = decodeEscape(src, j + 1);
      value += d.ch;
      j = d.end;
      continue;
    }
    if (src[j] === q) return { value, end: j + 1 };
    if (src[j] === "\n") throw new Error(`unterminated string at ${i}`);
    value += src[j];
    j++;
  }
  throw new Error(`unterminated string at ${i}`);
}

function readRegex(src, i) {
  let j = i + 1;
  let cls = false;
  while (j < src.length) {
    if (src[j] === "\\") { j += 2; continue; }
    if (!cls && src[j] === "[") { cls = true; j++; continue; }
    if (cls && src[j] === "]") { cls = false; j++; continue; }
    if (!cls && src[j] === "/") {
      j++;
      while (/[a-z]/i.test(src[j] ?? "")) j++;
      return j;
    }
    if (src[j] === "\n") throw new Error(`unterminated regex at ${i}`);
    j++;
  }
  throw new Error(`unterminated regex at ${i}`);
}

function readNumber(src, i) {
  let j = i;
  if (src[j] === "0" && /[xob]/i.test(src[j + 1] ?? "")) {
    j += 2;
    while (/[0-9a-f_]/i.test(src[j] ?? "")) j++;
  } else {
    while (/[0-9_]/.test(src[j] ?? "")) j++;
    if (src[j] === "." && /[0-9]/.test(src[j + 1] ?? "")) {
      j++;
      while (/[0-9_]/.test(src[j] ?? "")) j++;
    }
    if (/[eE]/.test(src[j] ?? "")) {
      const k = j + 1;
      const sign = src[k] === "+" || src[k] === "-" ? k + 1 : k;
      if (/[0-9]/.test(src[sign] ?? "")) {
        j = sign;
        while (/[0-9_]/.test(src[j] ?? "")) j++;
      }
    }
  }
  if (src[j] === "n") j++;
  return j;
}

/** Domain prefix, the bare directory name, or null when the text is not a bergwacht literal. */
function classify(value) {
  if (!value.startsWith("bergwacht")) return null;
  if (!value.startsWith("bergwacht/") && !value.startsWith("bergwacht-")) return { kind: "other", token: value };
  const cut = value.search(/[|\n\r]/);
  const token = cut === -1 ? value : value.slice(0, cut);
  if (!/^bergwacht[/-]/.test(token)) return { kind: "other", token: value };
  return { kind: "domain", token };
}

function scanRange(src, start, tokens, stopAtBrace) {
  let i = start;
  let brace = 0;
  let exprValue = false;
  const len = src.length;

  const skipWsComments = () => {
    for (;;) {
      while (i < len && /[ \t\r\n]/.test(src[i])) i++;
      if (src.startsWith("//", i)) {
        const n = src.indexOf("\n", i);
        i = n < 0 ? len : n + 1;
        continue;
      }
      if (src.startsWith("/*", i)) {
        const n = src.indexOf("*/", i + 2);
        if (n < 0) throw new Error(`unterminated block comment at ${i}`);
        i = n + 2;
        continue;
      }
      break;
    }
  };

  while (i < len) {
    skipWsComments();
    if (i >= len) break;
    if (stopAtBrace && brace === 0 && src[i] === "}") return i + 1;

    const c = src[i];

    if (c === "'" || c === '"') {
      const s = readQuoted(src, i);
      const t = classify(s.value);
      if (t) tokens.push(t);
      i = s.end;
      exprValue = true;
      continue;
    }

    if (c === "`") {
      i++;
      let value = "";
      let closed = false;
      while (i < len) {
        if (src[i] === "\\") {
          const d = decodeEscape(src, i + 1);
          value += d.ch;
          i = d.end;
          continue;
        }
        if (src[i] === "`") {
          const t = classify(value);
          if (t) tokens.push(t);
          i++;
          closed = true;
          break;
        }
        if (src[i] === "$" && src[i + 1] === "{") {
          const t = classify(value);
          if (t) tokens.push(t);
          value = "";
          i = scanRange(src, i + 2, tokens, true);
          continue;
        }
        value += src[i];
        i++;
      }
      if (!closed) throw new Error(`unterminated template at ${start}`);
      exprValue = true;
      continue;
    }

    if (c === "/" && !exprValue) {
      i = readRegex(src, i);
      exprValue = true;
      continue;
    }
    if (c === "/" && exprValue) {
      i++;
      if (src[i] === "=") i++;
      exprValue = false;
      continue;
    }

    if (c === "." && /[0-9]/.test(src[i + 1] ?? "")) {
      i = readNumber(src, i);
      exprValue = true;
      continue;
    }
    if (c === ".") { i++; exprValue = false; continue; }
    if (/[0-9]/.test(c)) {
      i = readNumber(src, i);
      exprValue = true;
      continue;
    }

    if (c === "#" || /[A-Za-z_$]/.test(c)) {
      const from = i;
      if (c === "#") i++;
      while (i < len && /[A-Za-z0-9_$]/.test(src[i])) i++;
      exprValue = !NON_VALUE.has(src.slice(from, i));
      continue;
    }

    if (c === "{") { brace++; i++; exprValue = false; continue; }
    if (c === "}") { brace--; i++; exprValue = true; continue; }
    if (c === "(" || c === "[") { i++; exprValue = false; continue; }
    if (c === ")" || c === "]") { i++; exprValue = true; continue; }
    if (c === "," || c === ";") { i++; exprValue = false; continue; }

    if (src.startsWith("=>", i) || src.startsWith("?.", i) || src.startsWith("??", i)) {
      i += 2; exprValue = false; continue;
    }
    if (src.startsWith("++", i) || src.startsWith("--", i)) {
      i += 2; continue;
    }
    if (src.startsWith("===", i) || src.startsWith("!==", i) || src.startsWith(">>>", i)) {
      i += 3; exprValue = false; continue;
    }
    if (src.startsWith("==", i) || src.startsWith("!=", i) || src.startsWith("<=", i) || src.startsWith(">=", i)
      || src.startsWith("&&", i) || src.startsWith("||", i) || src.startsWith("<<", i) || src.startsWith(">>", i)
      || src.startsWith("**", i)) {
      i += 2; exprValue = false; continue;
    }
    if ("?:~!&|+-*%^<>=".includes(c)) { i++; exprValue = false; continue; }

    throw new Error(`unexpected ${JSON.stringify(c)} at ${i}`);
  }
  if (stopAtBrace) throw new Error(`unclosed template expression from ${start}`);
  return i;
}

function census(dir) {
  const domains = new Map();
  const other = new Set();
  for (const file of walk(dir)) {
    const src = readFileSync(file, "utf8");
    const tokens = [];
    try {
      scanRange(src, 0, tokens, false);
    } catch (err) {
      throw new Error(`${path.relative(dir, file)}: ${err.message}`);
    }
    const rel = path.relative(dir, file);
    for (const t of tokens) {
      if (t.kind === "domain") {
        if (!domains.has(t.token)) domains.set(t.token, []);
        const files = domains.get(t.token);
        if (!files.includes(rel)) files.push(rel);
      } else {
        other.add(t.token);
      }
    }
  }
  return { domains, other };
}

function prefixesOf(list) {
  if (!Array.isArray(list)) return [];
  return list.map((d) => (d && typeof d.prefix === "string" ? d.prefix : ""));
}

test("domain prefixes are distinct and none is a prefix of another", () => {
  assert.ok(Array.isArray(DOMAINS) && DOMAINS.length > 0, "export DOMAINS as a non-empty { name, prefix }[] from src/domains.mjs");
  for (const d of DOMAINS) {
    assert.equal(typeof d?.name, "string", "domain name");
    assert.ok(d.name.length > 0, "domain name is empty");
    assert.equal(typeof d.prefix, "string", "domain prefix");
    assert.match(d.prefix, /^bergwacht[/-]/, d.prefix);
  }
  const names = DOMAINS.map((d) => d.name);
  assert.equal(new Set(names).size, names.length, `duplicate domain name: ${names.join(", ")}`);
  const prefixes = DOMAINS.map((d) => d.prefix);
  for (let i = 0; i < prefixes.length; i++) {
    for (let j = i + 1; j < prefixes.length; j++) {
      const a = prefixes[i];
      const b = prefixes[j];
      assert.ok(a !== b && !a.startsWith(b) && !b.startsWith(a), `${a} and ${b} collide`);
    }
  }
});

test("every bergwacht string literal in src is registered, including bergwacht/link/v1", () => {
  const { domains, other } = census(srcDir);
  for (const s of other) {
    assert.equal(s, "bergwacht", `bergwacht literal is neither a domain nor the config directory name: ${JSON.stringify(s)}`);
  }
  const found = new Set(domains.keys());
  const registered = new Set(prefixesOf(DOMAINS));
  const missing = [...found].filter((t) => !registered.has(t)).sort();
  const extra = [...registered].filter((t) => t && !found.has(t)).sort();
  const where = [...domains.entries()].sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([token, files]) => `${token} (${files.join(", ")})`).join("\n");
  assert.deepEqual({ missing, extra }, { missing: [], extra: [] }, `domain census\n${where}`);
  assert.ok(registered.has("bergwacht/link/v1"), "bergwacht/link/v1 is missing from DOMAINS");
});
