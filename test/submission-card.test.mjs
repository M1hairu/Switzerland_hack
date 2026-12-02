// #325: docs/SUBMISSION.md matches the public project card as updated on 2026-12-03.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sub = readFileSync(join(root, "docs/SUBMISSION.md"), "utf8");
const flat = sub.replace(/\s+/g, " ");

/** Body of the first fenced block after a `## <heading>` line. */
function fenceAfter(heading) {
  const at = sub.indexOf(`\n## ${heading}\n`);
  assert.ok(at >= 0, `section "## ${heading}" exists`);
  const m = sub.slice(at).match(/```\n([\s\S]*?)```/);
  assert.ok(m, `"${heading}" has a fenced block to paste`);
  return m[1];
}

test("the portal has no 'Check again' button: SUBMISSION does not ask for it", () => {
  assert.doesNotMatch(sub, /check again/i);
});

test("ExitVault is live on Diana: SUBMISSION does not call it undeployed", () => {
  assert.doesNotMatch(flat, /ExitVault[^.]{0,80}not deployed/i);
  assert.ok(flat.includes("0x8049a4d8d44221b4f38dc20109fe723f479a6a15"), "the vault address is quoted");
});

test("the address paste block fits the portal's 5-address limit, with no duplicates", () => {
  const addrs = fenceAfter("Testnet addresses").split("\n").map((l) => l.trim()).filter(Boolean);
  assert.ok(addrs.length > 0 && addrs.length <= 5, `${addrs.length} addresses`);
  for (const a of addrs) assert.match(a, /^qor1[0-9a-z]{38}$/);
  assert.equal(new Set(addrs).size, addrs.length);
});

test("the card's Description and How it's made are in SUBMISSION as pasted", () => {
  const description = fenceAfter("Description (as on the card)");
  assert.match(description, /^Businesses want rollups for payments/);
  assert.ok(description.includes("https://bergwacht.nedovost.org/verify.html"), "verifier link");
  assert.ok(description.includes("qorechain/qorechain-rdk#6"), "upstream issue");
  const made = fenceAfter("How it's made (as on the card)");
  assert.match(made, /^Node\.js 22/);
  assert.ok(made.includes("20 threats (T1-T20)"));
  assert.doesNotMatch(made, /11 threats/);
});

// #326 review: the card's numbers come from the evidence files, not from memory.
test("the card's network-board number matches the snapshot and does not call our own batches 'other'", () => {
  const board = JSON.parse(readFileSync(join(root, "evidence/network-board.json"), "utf8"));
  const rows = board.rows.filter((r) => typeof r.batches === "number");
  const all = rows.reduce((s, r) => s + r.verified, 0);
  const others = rows.filter((r) => r.rollup !== "bergwacht-1").reduce((s, r) => s + r.verified, 0);
  const description = fenceAfter("Description (as on the card)");
  const m = description.match(/re-executed (\d+) batches( of other)?/);
  assert.ok(m, "the Description quotes the board");
  assert.equal(Number(m[1]), m[2] ? others : all, m[0]);
});

test("the card says batch 3 was submitted by hand, as README and T18 do", () => {
  assert.match(fenceAfter("Description (as on the card)"), /batch 3 by hand/);
});

test("the card's threat count is THREAT_MODEL's own", () => {
  const n = (readFileSync(join(root, "THREAT_MODEL.md"), "utf8").match(/^### T\d+\. /gm) ?? []).length;
  assert.ok(fenceAfter("How it's made (as on the card)").includes(`${n} threats (T1-T${n})`), `${n} threats`);
});

test("every pasted address is one of ours: it has a row in the address table", () => {
  const table = sub.slice(sub.indexOf("| Address | Role |"));
  for (const a of fenceAfter("Testnet addresses").split("\n").map((l) => l.trim()).filter(Boolean)) {
    assert.ok(table.includes(`| \`${a}\` |`), a);
  }
});
