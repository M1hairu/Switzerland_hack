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

test("the Qorva board excerpt is dated and README quotes it", () => {
  const ev = JSON.parse(read("evidence/qorva-board-bergwacht-1.json"));
  assert.match(ev.fetched_at_utc, /^2026-12-02T/);
  assert.equal(ev.rollup.rollupId, "bergwacht-1");
  assert.equal(ev.rollup.diverged, 0);
  assert.equal(ev.rollup.matched, ev.rollup.batchCount);
  const readme = read("README.md");
  assert.ok(readme.includes(`${ev.rollup.matched}/${ev.rollup.batchCount} batches reproduced`));
  assert.ok(readme.includes("evidence/qorva-board-bergwacht-1.json"));
  assert.doesNotMatch(readme, /3 of 3/);
  const submission = read("docs/SUBMISSION.md").replace(/\s+/g, " ");
  assert.ok(submission.includes(`${ev.rollup.matched}/${ev.rollup.batchCount}`), "SUBMISSION quotes the same Qorva figure");
});

// #277: the network board re-executes the based rollups whose history the node still serves, not "every" one.
test("no doc says the board re-executes every based rollup without the pruned-history qualifier", () => {
  for (const name of [...DOCS, "web/index.html"]) {
    const flat = read(name).replace(/\s+/g, " ");
    for (const m of flat.matchAll(/re-execut\w* every based[^.|]{0,60}/gi)) {
      assert.match(m[0], /still serves?/i, `${name}: "${m[0]}"`);
    }
  }
});

test("SUBMISSION and README state the board coverage the snapshot holds (re-executed of based)", () => {
  const board = JSON.parse(read("evidence/network-board.json"));
  const based = board.rows.filter((r) => !/^not based/.test(r.note ?? "")).length;
  const done = board.rows.filter((r) => r.ok === true).length;
  const phrase = `${done} of ${based}`;
  for (const name of ["README.md", "docs/SUBMISSION.md"]) {
    assert.ok(read(name).replace(/\s+/g, " ").includes(`${phrase}`), `${name} says "${phrase}"`);
  }
});

test("README: the disclosure ticket lists the three addresses it was sealed to, not 'auditor addresses'", () => {
  assert.doesNotMatch(read("README.md").replace(/\s+/g, " "), /three auditor addresses/);
});

test("THREAT_MODEL has no source line numbers (they rot); AI_USAGE names #260 next to #50", () => {
  assert.doesNotMatch(read("THREAT_MODEL.md"), /src\/\w+\.mjs:\d+/);
  const ai = read("AI_USAGE.md");
  assert.match(ai, /#260/);
  assert.match(ai, /#50/);
});

test("README: an unanchored batch that kept an anchored root has a valid receipt, and README says why; no dated test count", () => {
  const readme = read("README.md").replace(/\s+/g, " ");
  const ev = JSON.parse(read("evidence/qorva-board-bergwacht-1.json"));
  const quoted = readme.match(/receipt for batch (\d+) valid/);
  if (quoted) {
    assert.equal(Number(quoted[1]), Number(ev.rollup.receipt.batchIndex), "README quotes the batch the evidence shows");
    assert.match(readme, new RegExp(`batch ${quoted[1]} is a watchtower batch with no anchor of its own, but it changed no state`), "README explains why an unanchored batch has a valid receipt");
    assert.doesNotMatch(readme, /issues no settlement receipt for it/);
  }
  assert.doesNotMatch(readme, /\(\d{3,4} tests on /, "no test count that goes stale every PR");
});

test("no other team is named anywhere: the challengers are watchtowers not run by us (#301)", () => {
  for (const f of ["README.md", "THREAT_MODEL.md", "docs/SUBMISSION.md", "evidence/ONCHAIN.md", "src/evidence.mjs", "docs/VIDEO.md"]) {
    assert.doesNotMatch(read(f), /wicketgate|timix648/i, f);
  }
});

test("the RDK finding is linked as published upstream, and the draft no longer says it was not submitted (#294)", () => {
  assert.match(read("README.md"), /github\.com\/qorechain\/qorechain-rdk\/issues\/6/);
  const draft = read("docs/upstream/qledger-generic-validator/README.md");
  assert.doesNotMatch(draft, /NOT SUBMITTED/);
  assert.match(draft, /qorechain-rdk\/issues\/6/);
});
