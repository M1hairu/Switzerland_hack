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

test("THREAT_MODEL headings are T1 through T19", () => {
  assert.deepEqual(ids, Array.from({ length: 19 }, (_, i) => `T${i + 1}`));
});

for (const id of ids) {
  test(`${id} is named by a test`, () => {
    const hit = files.filter((name) => mentions(id, sources.get(name)));
    assert.ok(hit.length > 0, `${id} heading has no test file that names ${id}`);
  });
}
