// #245: on the public site the auditor view is refused (403, no key on the host). The page must say
// so and show the difference, not leave the public rows on screen under the "Auditor view" tab.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(path.join(ROOT, "web/index.html"), "utf8");

test("#245 a refused auditor view renders the explanation panel, the capture and the ticket link", () => {
  assert.match(html, /if \(d\.error && requestedView === "auditor" && \/auditor view is off\/\.test\(d\.error\)\)\s*\{\s*paint\("inbox", AUDITOR_OFF\)/);
  assert.match(html, /never leaves the auditor's machine/);
  assert.match(html, /src="auditor-view\.jpg"/);
  assert.ok(existsSync(path.join(ROOT, "web/auditor-view.jpg")), "capture committed");
  assert.match(html, /href="\/verify\.html\?file=ticket-bergwacht-1-23\.json"/);
  assert.ok(existsSync(path.join(ROOT, "evidence/ticket-bergwacht-1-23.json")), "the linked ticket exists");
});

test("#245 the public view shows the ciphertext tail again", () => {
  assert.doesNotMatch(html, /\.cipher \{ display: none; \}/);
});
