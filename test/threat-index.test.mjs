// Each ### T<n> heading in THREAT_MODEL.md must be named by some other test file.
// This file is excluded from the scan: a title here that says "T7" is not a test of T7.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const model = readFileSync(join(root, "THREAT_MODEL.md"), "utf8");
const ids = [...model.matchAll(/^### (T\d+)\. /gm)].map((m) => m[1]);

const files = readdirSync(join(root, "test"))
  .filter((name) => name.endsWith(".test.mjs") && name !== "threat-index.test.mjs")
  .sort();
const sources = new Map(files.map((name) => [name, readFileSync(join(root, "test", name), "utf8")]));

function mentions(id, text) {
  return new RegExp(`(?:^|[^A-Za-z0-9])${id}(?![0-9])`).test(text);
}

// Threats no test exercises yet. When a test names one, it must leave this set.
const KNOWN_GAPS = new Set(["T2", "T3", "T9", "T10", "T14"]);

test("THREAT_MODEL headings are T1..Tn with no gaps", () => {
  assert.ok(ids.length > 0);
  assert.deepEqual(ids, ids.map((_, i) => `T${i + 1}`));
});

test("every known gap is a heading and still unnamed by any test", () => {
  for (const id of KNOWN_GAPS) {
    assert.ok(ids.includes(id), `${id} in KNOWN_GAPS is not a THREAT_MODEL heading`);
    const hit = files.filter((name) => mentions(id, sources.get(name)));
    assert.deepEqual(hit, [], `${id} is now named by ${hit.join(", ")}: remove it from KNOWN_GAPS`);
  }
});

for (const id of ids) {
  if (KNOWN_GAPS.has(id)) continue;
  test(`${id} is named by a test`, () => {
    const hit = files.filter((name) => mentions(id, sources.get(name)));
    assert.ok(hit.length > 0, `${id} heading has no test file that names ${id}`);
  });
}
