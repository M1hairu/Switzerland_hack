// #150: web/verify.html checks a receipt or a ticket in the browser. The page loads the committed
// bundle web/verify/verify.js; these tests import that same file and compare it, check by check,
// with the CLI (`bergwacht verify` / `check-ticket`), both answering from the same recorded chain
// responses (test/fixtures/web-verify/chain.json.gz), so nothing here touches the network.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { postedDataHash, bytesToHex } from "@qorechain/rdk";
import { load, fixtureFetch } from "./fixtures/web-verify/fetch-fixture.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = path.join(ROOT, "test/fixtures/web-verify/chain.json.gz");
const BUNDLE = path.join(ROOT, "web/verify/verify.js");
const chain = load(FIXTURE);
const readJson = (p) => JSON.parse(readFileSync(path.join(ROOT, p), "utf8"));
const RECEIPT = "evidence/receipt-bergwacht-1-batch0.json";
const TICKET = "evidence/ticket-bergwacht-1-23.json";

const bundle = () => import(pathToFileURL(BUNDLE).href);
const offline = (extra = {}) => ({ fetch: fixtureFetch(chain), mode: "direct", ...extra });

/** Run the real CLI offline against the recording; return { valid, checks } parsed from its output. */
function cli(cmd, json) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bw-webverify-"));
  const file = path.join(dir, "in.json");
  writeFileSync(file, JSON.stringify(json));
  const r = spawnSync(process.execPath, ["--import", path.join(ROOT, "test/fixtures/web-verify/fetch-fixture.mjs"), path.join(ROOT, "bin/bergwacht.mjs"), cmd, file], {
    cwd: ROOT, encoding: "utf8", env: { ...process.env, FIXTURE_FILE: FIXTURE, FIXTURE_RECORD: "", BERGWACHT_DIR: path.join(dir, "home"), NO_COLOR: "1", FORCE_COLOR: "" },
  });
  const out = r.stdout;
  assert.match(out, /VALID/, `CLI ${cmd} printed a verdict (stderr: ${r.stderr})`);
  const checks = {};
  for (const m of out.matchAll(/^\s+([✓✗]) (\w+)$/gm)) checks[m[2]] = m[1] === "✓";
  return { valid: /: VALID\b/.test(out) && !/NOT VALID/.test(out), checks, exit: r.status };
}

const flipLast = (h) => h.slice(0, -1) + (parseInt(h.at(-1), 16) ^ 1).toString(16);

for (const [name, cmd, file, field] of [
  ["receipt", "verify", RECEIPT, "stateRoot"],
  ["ticket", "check-ticket", TICKET, "contentKey"],
]) {
  test(`browser bundle gives the CLI's per-check result for ${file}`, async () => {
    const { verifyFile } = await bundle();
    const json = readJson(file);
    const want = cli(cmd, json);
    assert.equal(want.valid, true);
    const got = await verifyFile(json, offline());
    assert.equal(got.kind, name);
    assert.equal(got.valid, true);
    assert.deepEqual(got.checks, want.checks);
    assert.ok(got.rows.every((r) => r.status === "valid"), "every row VALID");
  });

  test(`one hex digit of the ${field} changed: NOT VALID in the bundle and in the CLI`, async () => {
    const { verifyFile, flipOneDigit } = await bundle();
    const json = readJson(file);
    const f = flipOneDigit(json);
    assert.equal(f.field, field);
    assert.equal(f.file[field], flipLast(json[field]), "exactly the last hex digit, one bit");
    assert.equal([...f.file[field]].filter((ch, i) => ch !== json[field][i]).length, 1);
    assert.deepEqual({ ...f.file, [field]: json[field] }, json, "nothing else changed");
    const want = cli(cmd, f.file);
    assert.equal(want.valid, false);
    assert.equal(want.exit, 2);
    const got = await verifyFile(f.file, offline());
    assert.equal(got.valid, false);
    assert.deepEqual(got.checks, want.checks);
    assert.ok(got.rows.some((r) => r.status === "not-valid"));
  });
}

test("a flipped receipt shows the checks after the first failure as not checked, not as failed", async () => {
  const { verifyFile, flipOneDigit } = await bundle();
  const got = await verifyFile(flipOneDigit(readJson(RECEIPT)).file, offline());
  assert.deepEqual(got.rows.map((r) => [r.key, r.status]), [
    ["rollupLayerBinding", "valid"], ["batchStateRoot", "not-valid"], ["anchorOnChain", "not-checked"],
    ["creatorAuthority", "not-checked"], ["chainBinding", "not-checked"], ["pqcSignature", "not-checked"], ["anchorFinal", "not-checked"],
  ]);
  assert.match(got.reason, /state root/);
});

test("a flipped ticket key: commitment and decryption fail, the binding checks are not reached", async () => {
  const { verifyFile, flipOneDigit } = await bundle();
  const got = await verifyFile(flipOneDigit(readJson(TICKET)).file, offline());
  assert.deepEqual(Object.fromEntries(got.rows.map((r) => [r.key, r.status])), {
    postOnChainMatches: "valid", keyMatchesCommitment: "not-valid", decrypts: "not-valid",
    boundToNextTx: "not-checked", sameWallet: "not-checked", amountAndPayee: "not-checked",
  });
});

test("the ticket's two posts come from a by-sequence query, not a scan of the whole rollup", async () => {
  const { verifyFile } = await bundle();
  const got = await verifyFile(readJson(TICKET), offline());
  assert.equal(got.scan, "targeted");
  assert.ok(got.reads.some((r) => /rdk_data_posted\.sequence/.test(decodeURIComponent(r.path))));
  assert.ok(!got.reads.some((r) => /rollup_id%3D%27bergwacht-1%27&/.test(r.path)), "no unbounded rollup query");
  assert.equal(got.body.ref, "RF18539007547034");
});

test("a node (or proxy) that serves a changed post is caught by the inbox accumulator: NOT VALID, nothing decrypted", async () => {
  const { verifyFile } = await bundle();
  const replay = fixtureFetch(chain);
  const lying = async (url, init) => {
    const res = await replay(url, init);
    if (!/rdk_data_posted/.test(decodeURIComponent(String(url)))) return res;
    const j = await res.json();
    // A consistent lie: one bit of each post changes, and so does the data_hash in its event, so the
    // post parses; only the chain's accumulator (read from another route) can tell.
    for (const tx of j.tx_responses) for (const m of tx.tx.body.messages) {
      if (!m.data) continue;
      const b = Buffer.from(m.data, "base64");
      const oldHash = bytesToHex(postedDataHash(new Uint8Array(b)));
      b[b.length - 1] ^= 1;
      m.data = b.toString("base64");
      const newHash = bytesToHex(postedDataHash(new Uint8Array(b)));
      for (const ev of tx.events) for (const a of ev.attributes) if (a.value === oldHash) a.value = newHash;
    }
    return new Response(JSON.stringify(j), { status: 200 });
  };
  const got = await verifyFile(readJson(TICKET), { fetch: lying, mode: "direct" });
  assert.equal(got.valid, false);
  assert.match(got.error, /do not match the chain's inbox accumulator/);
  assert.equal(got.body, undefined);
});

test("every read is logged with its route; a CORS / network failure falls back to the same-origin proxy", async () => {
  const { verifyFile, DEFAULT_REST } = await bundle();
  const replay = fixtureFetch(chain);
  const seen = [];
  const corsBlocked = async (url, init) => {
    seen.push(String(url));
    if (String(url).startsWith(DEFAULT_REST)) throw new TypeError("Failed to fetch");
    return replay(`https://proxy.invalid${String(url).replace(/^\/rpc\/rest/, "")}`, init);
  };
  const got = await verifyFile(readJson(RECEIPT), { fetch: corsBlocked, mode: "auto", proxyRest: "/rpc/rest" });
  assert.equal(got.valid, true);
  assert.ok(got.reads.length >= 4);
  assert.ok(got.reads.filter((r) => r.status !== 0).every((r) => r.route === "proxy"), "answers came through the proxy");
  assert.equal(seen.filter((u) => u.startsWith(DEFAULT_REST)).length, 1, "direct is tried once, then the proxy sticks");
  const direct = await verifyFile(readJson(RECEIPT), { fetch: corsBlocked, mode: "direct" });
  assert.equal(direct.valid, false, "direct only: no silent proxy");
});

test("a file that is neither a receipt nor a ticket, or names a rollup outside the id alphabet, is refused before any read", async () => {
  const { verifyFile, kindOf } = await bundle();
  assert.equal(kindOf({ hello: 1 }), undefined);
  await assert.rejects(verifyFile({ hello: 1 }, offline()), /neither a settlement receipt nor a disclosure ticket/);
  const bad = { ...readJson(TICKET), rollupId: "x' OR tx.height>0 AND a='" };
  const r = await verifyFile(bad, offline({ fetch: async () => { throw new Error("must not read"); } }));
  assert.equal(r.valid, false);
  assert.match(r.error, /rollup id/);
});

test("the bundle is browser code: no Node built-ins, no require", () => {
  const src = readFileSync(BUNDLE, "utf8");
  assert.doesNotMatch(src, /from\s*["']node:|require\(["']/);
});

test("verify.html loads the committed bundle and offers every receipt and ticket in evidence/", () => {
  const html = readFileSync(path.join(ROOT, "web/verify.html"), "utf8");
  assert.match(html, /import[^;]*from\s*["']\.\/verify\/verify\.js["']/);
  const ours = readdirSync(path.join(ROOT, "evidence")).filter((f) => /^(receipt|ticket)-.*\.json$/.test(f));
  for (const f of ours) assert.ok(html.includes(f), `verify.html lists ${f}`);
  assert.equal((html.match(/<style\b/g) ?? []).length, 1, "one <style> block");
});

// #201: the verifier wears the same identity as the dashboard (web/brand.css), with every id the
// page script and the tests rely on kept.
test("#201 verify.html uses web/brand.css: its palette and fonts, the mark linking home, square corners", () => {
  const html = readFileSync(path.join(ROOT, "web/verify.html"), "utf8");
  const style = html.match(/<style\b[^>]*>([\s\S]*?)<\/style>/)[1];
  assert.match(html, /<link rel="stylesheet" href="brand\.css">/);
  assert.match(html, /<link rel="icon" href="mark\.svg"/);
  for (const v of ["--night", "--parchment", "--silver", "--gold", "--coral", "--hair", "--field", "--serif", "--mono"]) {
    assert.ok(style.includes(`var(${v})`), `uses var(${v})`);
  }
  // the palette and fonts come from brand.css only: no local hex colours or font stacks
  assert.doesNotMatch(style, /--(gold|coral|serif|mono|bg|ink|sans)\s*:/, "no local redefinition of brand variables");
  assert.doesNotMatch(style, /#[0-9a-fA-F]{3,8}\b/, "no hard-coded hex colours");
  assert.doesNotMatch(style, /Inter|Helvetica|Arial|Palatino/, "no foreign fonts");
  for (const m of style.matchAll(/border-radius\s*:\s*([^;}]+)/g)) assert.ok(["0", "14px"].includes(m[1].trim()), "square corners; 14px only on the frosted result panel (#315)");
  // header: the mark and the name, linking back to the dashboard
  const header = html.match(/<header\b[\s\S]*?<\/header>/)?.[0] ?? "";
  assert.match(header, /<a [^>]*href="\/"[^>]*>[\s\S]*<svg[^>]*class="mark"[\s\S]*Bergwacht[\s\S]*<\/a>/);
  // every id the page script uses is still in the markup
  for (const id of ["drop", "pick", "ours", "cfg", "rest", "proxy", "mode", "out", "warn", "verdict", "title", "fields", "flip", "restore", "busy", "reason", "checks", "disclosed", "readsec", "readsum", "reads"]) {
    assert.match(html, new RegExp(`id="${id}"`), `#${id} kept`);
  }
});

test("web/verify/verify.js is the current build of src/verify-core.mjs", async (t) => {
  let build;
  try { ({ build } = await import("../scripts/build-web.mjs")); } catch (e) {
    if (process.env.CI || !/'esbuild'/.test(e.message)) throw e;
    return t.skip(`esbuild not installed here (${e.code ?? e.message}); CI runs this check`);
  }
  const fresh = await build({ write: false });
  assert.equal(fresh, readFileSync(BUNDLE, "utf8"), "run: node scripts/build-web.mjs");
});

// #181: a link that points the page at somebody else's node must say so.
test("#181 endpointWarnings: default endpoints are silent, a foreign node or odd mode warns", async () => {
  const b = await bundle();
  assert.equal(typeof b.endpointWarnings, "function");
  assert.deepEqual(b.endpointWarnings({ rest: b.DEFAULT_REST, proxyRest: b.DEFAULT_PROXY_REST, mode: "auto" }), []);
  assert.deepEqual(b.endpointWarnings({ rest: ` ${b.DEFAULT_REST} `, proxyRest: b.DEFAULT_PROXY_REST, mode: "direct" }), []);
  const rest = b.endpointWarnings({ rest: "https://evil.example/", proxyRest: b.DEFAULT_PROXY_REST, mode: "auto" });
  assert.equal(rest.length, 1);
  assert.match(rest[0], /evil\.example/);
  const proxy = b.endpointWarnings({ rest: b.DEFAULT_REST, proxyRest: "https://evil.example/rpc", mode: "auto" });
  assert.equal(proxy.length, 1);
  assert.match(proxy[0], /proxy/i);
  assert.ok(b.endpointWarnings({ rest: b.DEFAULT_REST, proxyRest: b.DEFAULT_PROXY_REST, mode: "proxy" }).length >= 1);
  assert.equal(b.endpointWarnings({ rest: "", proxyRest: "", mode: "auto" }).length, 2);
});

// #215: the same bundle shows a data receipt as INCLUSION only. Included is not executed: the row
// for execution always says "not checked" here, because only a replay of the batch can tell.
test("#215 inclusionView: a sealed post and its L2 payment in one batch read as included, execution not checked, no plaintext", async () => {
  const { inclusionView, INCLUSION_CHECKS } = await bundle();
  assert.equal(typeof inclusionView, "function");
  const { randomBytes } = await import("node:crypto");
  const { qledgerKeypairFromSeed, kemKeypairFromSeed, signQledgerTx, encodeQledgerTx } = await import("@qorechain/rdk");
  const { sealInstruction } = await import("../src/sealed.mjs");
  const { makeDataReceipt } = await import("../src/data-receipt.mjs");
  const env = { chainId: "qorechain-diana", rollupId: "bergwacht-test" };
  const ana = qledgerKeypairFromSeed(randomBytes(32)), ben = qledgerKeypairFromSeed(randomBytes(32));
  const aud = kemKeypairFromSeed(randomBytes(64));
  const txBytes = encodeQledgerTx(signQledgerTx({ ...env, ...ana, nonce: 0, to: ben.accountId, amount: 918_273 }));
  const sealed = sealInstruction({ ...env, txBytes, recipients: [{ member: "qor1auditor", encapsulationKey: aud.publicKey }], body: { iban: "CH5604835012345678009" } });
  const entries = [{ seq: 4, poster: "qor1ana", payload: sealed }, { seq: 5, poster: "qor1ana", payload: txBytes }];
  const receipt = makeDataReceipt({ ...env, seq: 4, entries, batch: { batchIndex: 2, status: "BATCH_STATUS_PENDING", inboxStart: 3, inboxEnd: 5, stateRoot: "ee".repeat(32) }, requireFinal: false });

  const v = inclusionView(receipt, sealed, txBytes);
  assert.equal(v.kind, "inclusion");
  assert.equal(v.included, true);
  assert.equal(v.final, false);
  assert.equal(v.executed, "not-checked");
  assert.deepEqual(v.rows.map((r) => r.key), [...INCLUSION_CHECKS.map(([k]) => k), "executed"]);
  assert.equal(v.rows.at(-1).status, "not-checked");
  assert.match(v.rows.at(-1).label, /replay/);
  assert.equal(v.rows.find((r) => r.key === "batchFinal").status, "not-valid");
  const shown = JSON.stringify(v);
  for (const s of ["CH5604835012345678009", "918273"]) assert.equal(shown.includes(s), false);

  const bad = sealed.slice(); bad[bad.length - 2] ^= 1;
  assert.equal(inclusionView(receipt, bad, txBytes).included, false);
});

// #265: the finality row. RDK reads the batch once (root check); the verifier's own read is the
// second GET of the batch endpoint, which these tests change.
function secondBatchRead(change) {
  const base = fixtureFetch(chain);
  let n = 0;
  return async (url, init) => {
    const res = await base(url, init);
    if (!/\/qorechain\/rdk\/v1\/batch\//.test(String(url)) || ++n < 2) return res;
    return change(res);
  };
}
const finalRow = (got) => got.rows.find((r) => r.key === "anchorFinal");

test("#265 receipt: the finality row is valid when the chain's finalized batch carries the root", async () => {
  const { verifyFile } = await bundle();
  const got = await verifyFile(readJson(RECEIPT), offline());
  assert.equal(got.finality.state, "final");
  assert.equal(finalRow(got).status, "valid");
});

test("#265 receipt: a different root at that index is root-mismatch (not valid), never final", async () => {
  const { verifyFile } = await bundle();
  const change = async (res) => {
    const j = await res.json();
    const b = j.batch ?? j;
    b.state_root = "00".repeat(32); b.stateRoot = "0x" + "00".repeat(32);
    return new Response(JSON.stringify(j), { status: 200 });
  };
  const got = await verifyFile(readJson(RECEIPT), offline({ fetch: secondBatchRead(change) }));
  assert.equal(got.finality.state, "root-mismatch");
  assert.equal(finalRow(got).status, "not-valid");
  assert.equal(got.valid, false);
});

test("#265 receipt: an unreadable finality read is unavailable (not checked), not root-mismatch and not final", async () => {
  const { verifyFile } = await bundle();
  const got = await verifyFile(readJson(RECEIPT), offline({ fetch: secondBatchRead(async () => new Response("down", { status: 503 })) }));
  assert.equal(got.finality.state, "unavailable");
  assert.equal(finalRow(got).status, "not-checked");
  assert.match(got.reason, /finality NOT CHECKED/);
});

test("#265 receipt headline: plain VALID only when final; otherwise it says so", async () => {
  const { verifyFile } = await bundle();
  assert.equal((await verifyFile(readJson(RECEIPT), offline())).headline, "VALID");
  const open = async (res) => { const j = await res.json(); const b = j.batch ?? j; b.status = "BATCH_STATUS_SUBMITTED"; return new Response(JSON.stringify(j), { status: 200 }); };
  const nf = await verifyFile(readJson(RECEIPT), offline({ fetch: secondBatchRead(open) }));
  assert.equal(nf.finality.state, "not-final");
  assert.equal(nf.headline, "VALID · not final yet");
  const un = await verifyFile(readJson(RECEIPT), offline({ fetch: secondBatchRead(async () => new Response("x", { status: 503 })) }));
  assert.equal(un.headline, "VALID · finality not checked");
});
