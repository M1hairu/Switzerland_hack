// #230: claims a judge can check in minutes. The docs must not promise more than the evidence holds:
// no "always-on" watchtower, no "independent" challengers (they are watchtowers not run by us), our
// own stolen-key exercise is not called a "Q-Day drill" (that is the organisers' event), and the
// network-board numbers in SUBMISSION are the snapshot's own, with its height and time.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => readFileSync(join(root, name), "utf8");
const DOCS = ["README.md", "docs/SUBMISSION.md", "THREAT_MODEL.md", "AI_USAGE.md"];

/** Prose only: fenced blocks and inline code spans removed (commands and file names keep old names). */
function prose(markdown) {
  return markdown.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
}

for (const name of DOCS) {
  test(`${name}: no "always-on" watchtower, no "independent" challengers`, () => {
    const text = prose(read(name));
    assert.doesNotMatch(text, /always[- ]on/i);
    assert.doesNotMatch(text, /independent (testnet )?(watchtowers?|challengers?)/i);
  });

  test(`${name}: our exercise is not called a "Q-Day drill" in prose`, () => {
    assert.doesNotMatch(prose(read(name)), /Q-Day drill/i);
  });
}

// The live dashboard is the first link a judge opens; its markup is checked raw (no markdown).
test("web/index.html: no \"always-on\" watchtower, no \"Q-Day drill\" label", () => {
  const html = read("web/index.html");
  assert.doesNotMatch(html, /always[- ]on/i);
  assert.doesNotMatch(html, /Q-Day drill/i);
});

test("AI_USAGE quotes the board snapshot with the rollups it skipped", () => {
  const board = JSON.parse(read("evidence/network-board.json"));
  const skipped = board.rows.filter((r) => r.note).length;
  const flat = read("AI_USAGE.md").replace(/\s+/g, " ");
  assert.ok(flat.includes(`${skipped} of ${board.rows.length} skipped`), `${skipped} of ${board.rows.length} skipped`);
});

test("README says where the armed watchtower runs and that batch txs are hybrid-signed", () => {
  const readme = read("README.md");
  assert.match(readme, /watch --subscribe --takeover 60/);
  assert.match(readme, /hybrid_signature_mode/);
});

test("SUBMISSION opens with the pitch and states the network board snapshot it quotes", () => {
  const sub = read("docs/SUBMISSION.md");
  const board = JSON.parse(read("evidence/network-board.json"));
  const rows = board.rows.filter((r) => typeof r.batches === "number");
  const withBatches = rows.filter((r) => r.batches > 0).length;
  const verified = rows.reduce((s, r) => s + r.verified, 0);
  const fraud = rows.reduce((s, r) => s + r.fraud, 0);
  const firstSection = sub.split(/^## /m)[1] ?? "";
  assert.match(firstSection, /^Pitch/, "the first section is the pitch");
  const flat = sub.replace(/\s+/g, " "); // markdown wraps lines anywhere
  assert.ok(flat.includes(String(board.height)), `board height ${board.height} quoted`);
  assert.ok(flat.includes(board.at.slice(0, 16).replace("T", " ")), `board time ${board.at} quoted`);
  assert.ok(flat.includes(`${board.rows.length} rollups`), `${board.rows.length} rollups listed`);
  assert.ok(flat.includes(`${withBatches} with batches`), `${withBatches} rollups with batches`);
  assert.ok(flat.includes(`${verified} batches`), `${verified} batches re-executed`);
  assert.ok(flat.includes(`${fraud} fraud`), `${fraud} fraud found`);
});

test("the Qorva board excerpt is dated and README quotes it; README credits Wicketgate's challengers", () => {
  const ev = JSON.parse(read("evidence/qorva-board-bergwacht-1.json"));
  assert.match(ev.fetched_at_utc, /^2026-12-02T/);
  assert.equal(ev.rollup.rollupId, "bergwacht-1");
  assert.equal(ev.rollup.diverged, 0);
  assert.equal(ev.rollup.matched, ev.rollup.batchCount);
  const readme = read("README.md");
  assert.ok(readme.includes(`${ev.rollup.matched}/${ev.rollup.batchCount} batches reproduced`));
  assert.ok(readme.includes("evidence/qorva-board-bergwacht-1.json"));
  assert.match(readme, /Wicketgate/);
  assert.doesNotMatch(readme, /3 of 3/);
  const submission = read("docs/SUBMISSION.md").replace(/\s+/g, " ");
  assert.ok(submission.includes(`${ev.rollup.matched}/${ev.rollup.batchCount}`), "SUBMISSION quotes the same Qorva figure");
});
