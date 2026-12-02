import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { explorerTx } from "../src/lib.mjs";
import { evidenceRows } from "../src/evidence.mjs";

const root = new URL("..", import.meta.url).pathname;
const walk = (d) => readdirSync(join(root, d)).flatMap((f) => {
  const p = join(d, f);
  return statSync(join(root, p)).isDirectory() ? walk(p) : [p];
});

test("explorerTx builds the working testnet URL", () => {
  assert.equal(explorerTx("AB12"), "https://explore.qore.network/tx/AB12?network=testnet");
});

test("no published file links the 404 explorer path", () => {
  const files = [...walk("evidence"), ...walk("docs"), ...walk("web"), ...walk("src"), ...walk("bin"), ...walk("scripts"),
    ...readdirSync(root).filter((f) => f.endsWith(".md"))].filter((f) => /\.(md|html|mjs|json)$/.test(f));
  const bad = files.filter((f) => readFileSync(join(root, f), "utf8").includes("qorechain-diana/tx/"));
  assert.deepEqual(bad, []);
});

test("the evidence generator emits the new link form", () => {
  const h = "A".repeat(64);
  const md = evidenceRows([{ kind: "tx", what: "x", hash: h, t: "2026-12-01T20:00:00.000Z" }], {}).join("\n");
  assert.ok(md.includes(`(https://explore.qore.network/tx/${h}?network=testnet)`), md);
});

test("no code builds an explorer link by hand (use explorerTx)", () => {
  const files = [...walk("bin"), ...walk("scripts"), ...walk("src")].filter((f) => f.endsWith(".mjs") && f !== "src/server.mjs" && f !== "src/lib.mjs");
  const bad = files.filter((f) => /EXPLORER\s*\+|\$\{EXPLORER\}/.test(readFileSync(join(root, f), "utf8")));
  assert.deepEqual(bad, []);
});
