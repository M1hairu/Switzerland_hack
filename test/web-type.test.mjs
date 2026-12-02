// #226: small explanatory text on the dashboard and the verifier must be readable. EB Garamond
// italic at 14–21px in silver on night was not: captions, labels, table heads and the status
// column are set upright in a self-hosted text face; Garamond is kept for big headings.
// #239: that text face is Source Serif 4 (OFL), the owner's pick — never Inter (template type).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const styleOf = (p) => read(p).match(/<style\b[^>]*>([\s\S]*?)<\/style>/)[1];

test("#239 brand.css defines --text from a self-hosted Source Serif 4, with its OFL licence; no Inter", () => {
  const css = read("web/brand.css");
  assert.match(css, /--text\s*:\s*"Source Serif 4"/);
  for (const w of [400, 500, 600]) {
    assert.match(css, new RegExp(`fonts/source-serif-4-latin-${w}-normal\\.woff2`));
    assert.ok(existsSync(path.join(ROOT, `web/fonts/source-serif-4-latin-${w}-normal.woff2`)), `source serif ${w} committed`);
  }
  assert.ok(existsSync(path.join(ROOT, "web/fonts/OFL-SourceSerif4.txt")));
  assert.doesNotMatch(css, /Inter|--sans/);
  for (const f of readdirSync(path.join(ROOT, "web/fonts"))) assert.doesNotMatch(f, /inter/i, `no Inter file: ${f}`);
});

for (const page of ["web/index.html", "web/verify.html"]) {
  test(`#226/#239 ${page}: body text in --text, no italic, Garamond only at heading sizes (>= 24px)`, () => {
    const style = styleOf(page);
    assert.match(style, /body\s*\{[^}]*font:[^;}]*var\(--text\)/, "body text in --text");
    assert.doesNotMatch(style, /var\(--sans\)/, "no --sans left");
    assert.doesNotMatch(style, /font-style\s*:\s*italic|font:\s*italic/, "no italic anywhere");
    for (const m of style.matchAll(/font:\s*(\d+)\s+(\d+(?:\.\d+)?)px[^;}]*var\(--serif\)/g)) {
      assert.ok(Number(m[2]) >= 24, `serif at ${m[2]}px: ${m[0]}`);
    }
    assert.doesNotMatch(style, /font-family:\s*var\(--serif\)/, "no serif by font-family on small text");
  });
}
