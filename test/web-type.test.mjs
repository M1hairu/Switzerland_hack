// #226: small explanatory text on the dashboard and the verifier must be readable. EB Garamond
// italic at 14–21px in silver on night was not: captions, labels, table heads and the status
// column are set in a self-hosted sans (Inter, OFL) upright; Garamond is kept for big headings.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const styleOf = (p) => read(p).match(/<style\b[^>]*>([\s\S]*?)<\/style>/)[1];

test("#226 brand.css defines --sans from a self-hosted Inter, with its OFL licence", () => {
  const css = read("web/brand.css");
  assert.match(css, /--sans\s*:\s*"Inter"/);
  for (const w of [400, 500, 600]) {
    assert.match(css, new RegExp(`fonts/inter-latin-${w}-normal\\.woff2`));
    assert.ok(existsSync(path.join(ROOT, `web/fonts/inter-latin-${w}-normal.woff2`)), `inter ${w} committed`);
  }
  assert.ok(existsSync(path.join(ROOT, "web/fonts/OFL-Inter.txt")));
});

for (const page of ["web/index.html", "web/verify.html"]) {
  test(`#226 ${page}: body text is sans, no italic serif, the serif only at heading sizes (>= 24px)`, () => {
    const style = styleOf(page);
    assert.match(style, /body\s*\{[^}]*font:[^;}]*var\(--sans\)/, "body text in --sans");
    assert.doesNotMatch(style, /font-style\s*:\s*italic|font:\s*italic/, "no italic anywhere");
    for (const m of style.matchAll(/font:\s*(\d+)\s+(\d+(?:\.\d+)?)px[^;}]*var\(--serif\)/g)) {
      assert.ok(Number(m[2]) >= 24, `serif at ${m[2]}px: ${m[0]}`);
    }
    assert.doesNotMatch(style, /font-family:\s*var\(--serif\)/, "no serif by font-family on small text");
  });
}
