// #149: the dashboard as a public, read-only site (BERGWACHT_PUBLIC=1 behind a reverse proxy).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// The key directory holds an "auditor.json" that is a directory: any attempt to read it throws
// EISDIR, so a 403 (not a 500) proves the auditor key was never touched.
const keyDir = mkdtempSync(path.join(tmpdir(), "bw-public-keys-"));
mkdirSync(path.join(keyDir, "auditor.json"));
process.env.BERGWACHT_DIR = keyDir;
const { createApp, assertNoKeys, boardFile } = await import("../src/server.mjs");

// A web root with the dashboard, the verifier pages (#150) and traps around it.
const site = mkdtempSync(path.join(tmpdir(), "bw-public-site-"));
const web = path.join(site, "web");
mkdirSync(path.join(web, "verify"), { recursive: true });
mkdirSync(path.join(web, ".hidden"));
writeFileSync(path.join(site, "secret.json"), '{"mnemonic":"SECRET-OUTSIDE-WEB"}');
writeFileSync(path.join(web, "index.html"), "<h1>dashboard</h1>");
writeFileSync(path.join(web, "verify.html"), "<h1>verify</h1>");
writeFileSync(path.join(web, "verify", "check.mjs"), "export const ok = 1;");
writeFileSync(path.join(web, "verify", "run.sh"), "echo SECRET-SCRIPT");
writeFileSync(path.join(web, ".env"), "SECRET-DOTFILE");
writeFileSync(path.join(web, ".hidden", "a.js"), "SECRET-HIDDEN");
symlinkSync(path.join(site, "secret.json"), path.join(web, "verify", "link.json"));
// evidence/*.json is public (committed to a public repo); the verifier page fetches it same-origin.
const evidence = path.join(site, "evidence");
mkdirSync(path.join(evidence, "sub"), { recursive: true });
writeFileSync(path.join(evidence, "receipt-x-batch0.json"), '{"receipt":1}');
writeFileSync(path.join(evidence, "ONCHAIN.md"), "SECRET-NOT-JSON");
writeFileSync(path.join(evidence, "sub", "deep.json"), '{"SECRET":"deep"}');
symlinkSync(path.join(site, "secret.json"), path.join(evidence, "link.json"));

// A fake QoreChain: records what reaches it.
const seen = [];
const upstream = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    seen.push({ method: req.method, url: req.url, host: req.headers.host, cookie: req.headers.cookie, authorization: req.headers.authorization, body });
    if (req.url.startsWith("/html")) { res.writeHead(200, { "content-type": "text/html" }); return res.end("<script>alert(1)</script>"); }
    if (req.url.startsWith("/big")) { res.writeHead(200, { "content-type": "application/json" }); return res.end("x".repeat(5000)); }
    res.writeHead(200, { "content-type": "application/json", "set-cookie": "s=1" });
    res.end(JSON.stringify({ upstream: true, url: req.url }));
  });
});

let base, limited;
const listen = (app) => new Promise((r) => { const s = http.createServer(app).listen(0, "127.0.0.1", () => r(s)); });
before(async () => {
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const up = `http://127.0.0.1:${upstream.address().port}`;
  const opts = { publicMode: true, webDir: web, evidenceDir: evidence, upstreams: { rest: up, tm: up, evm: up }, rpcLimits: { bodyBytes: 1024, responseBytes: 4096, perMinute: 1000 } };
  const s = await listen(createApp(opts));
  base = { server: s, port: s.address().port };
  const l = await listen(createApp({ ...opts, rpcLimits: { ...opts.rpcLimits, perMinute: 3 } }));
  limited = { server: l, port: l.address().port };
});
after(() => { base?.server.close(); limited?.server.close(); upstream.close(); });

/** Raw request: the path goes on the wire exactly as written (no client-side normalisation). */
function req(rawPath, { method = "GET", body, headers = {}, port = base.port } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, path: rawPath, method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers } }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    r.on("error", reject);
    if (body) r.write(body);
    r.end();
  });
}

test("T20 public mode: the auditor view is refused with 403 and the auditor key is never read", async () => {
  const r = await req("/api/inbox?view=auditor");
  assert.equal(r.status, 403);
  assert.match(JSON.parse(r.body).error, /auditor view/i);
});

test("public mode refuses to start next to keys: an empty key dir passes, a role file fails", () => {
  const empty = mkdtempSync(path.join(tmpdir(), "bw-public-empty-"));
  assert.doesNotThrow(() => assertNoKeys(empty));
  const withKey = mkdtempSync(path.join(tmpdir(), "bw-public-key-"));
  writeFileSync(path.join(withKey, "operator.json"), "{}");
  assert.throws(() => assertNoKeys(withKey), /operator/);
});

test("/api/config tells the page it is public and where the read-only proxy is", async () => {
  const r = await req("/api/config");
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body), { public: true, rpc: { rest: "/rpc/rest", tm: "/rpc/tm", evm: "/rpc/evm" } });
});

test("static: index, verify.html, verify/*.mjs and extensionless /verify are served with their types", async () => {
  const root = await req("/");
  assert.equal(root.status, 200);
  assert.match(root.headers["content-type"], /text\/html/);
  assert.equal(root.body, "<h1>dashboard</h1>");
  assert.equal((await req("/index.html")).body, "<h1>dashboard</h1>");
  assert.equal((await req("/verify.html")).body, "<h1>verify</h1>");
  assert.equal((await req("/verify")).body, "<h1>verify</h1>");
  const mod = await req("/verify/check.mjs");
  assert.equal(mod.status, 200);
  assert.match(mod.headers["content-type"], /text\/javascript/);
  assert.equal(mod.headers["x-content-type-options"], "nosniff");
});

test("#253 the public dashboard links to a served judge guide", async (t) => {
  const server = await listen(createApp({ publicMode: true }));
  t.after(() => server.close());
  const port = server.address().port;
  const dashboard = await req("/", { port });
  assert.equal(dashboard.status, 200);
  const link = dashboard.body.match(/href="(\/judge\.html)"/);
  assert.ok(link, "the dashboard has a judge guide link");

  const guide = await req(link[1], { port });
  assert.equal(guide.status, 200);
  assert.match(guide.headers["content-type"], /text\/html/);
});

test("static: traversal, dotfiles, symlinks out, unknown extensions and non-GET are refused", async () => {
  for (const p of [
    "/../secret.json", "/%2e%2e/secret.json", "/verify/..%2f..%2fsecret.json", "/verify/%2e%2e%2f%2e%2e%2fsecret.json",
    "/..%5csecret.json", "/verify/link.json", "/.env", "/.hidden/a.js", "/verify/run.sh", "/verify/", "/verify/check.mjs%00.html",
    "/%2fetc%2fpasswd", "//etc/passwd", "/package.json",
  ]) {
    const r = await req(p);
    assert.ok(r.status === 404 || r.status === 400, `${p} → ${r.status}`);
    assert.doesNotMatch(r.body, /SECRET|root:/, p);
  }
  assert.equal((await req("/", { method: "POST" })).status, 405);
});

test("evidence: /evidence/<name>.json is served read-only; nothing else from evidence/", async () => {
  const r = await req("/evidence/receipt-x-batch0.json");
  assert.equal(r.status, 200);
  assert.match(r.headers["content-type"], /application\/json/);
  assert.equal(r.body, '{"receipt":1}');
  for (const p of ["/evidence/ONCHAIN.md", "/evidence/sub/deep.json", "/evidence/link.json", "/evidence/../secret.json", "/evidence/..%2fsecret.json", "/evidence/", "/evidence/.json"]) {
    const x = await req(p);
    assert.equal(x.status, 404, p);
    assert.doesNotMatch(x.body, /SECRET/, p);
  }
  assert.equal((await req("/evidence/receipt-x-batch0.json", { method: "POST" })).status, 405);
});

test("rpc proxy: REST and Tendermint GETs reach the fixed upstream with path and query, no cookies either way", async () => {
  seen.length = 0;
  const r = await req("/rpc/rest/qorechain/rdk/v1/rollups/bergwacht-1?x=1", { headers: { cookie: "c=1", authorization: "Bearer t" } });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body), { upstream: true, url: "/qorechain/rdk/v1/rollups/bergwacht-1?x=1" });
  assert.equal(r.headers["set-cookie"], undefined);
  assert.equal(seen[0].cookie, undefined);
  assert.equal(seen[0].authorization, undefined);
  assert.equal((await req("/rpc/tm/abci_query?path=%22/x%22")).status, 200);
  assert.equal(seen[1].url, '/abci_query?path=%22/x%22');
  // a path that looks like another host stays on the upstream
  seen.length = 0;
  await req("/rpc/rest//evil.example/x");
  assert.ok(seen.every((s) => s.host === `127.0.0.1:${upstream.address().port}`));
});

test("rpc proxy: writes are refused (REST POST, Tendermint broadcast, unknown upstream)", async () => {
  seen.length = 0;
  assert.equal((await req("/rpc/rest/cosmos/tx/v1beta1/txs", { method: "POST", body: "{}" })).status, 405);
  assert.equal((await req("/rpc/tm/broadcast_tx_sync?tx=0x00")).status, 403);
  assert.equal((await req("/rpc/tm/unsafe_flush_mempool")).status, 403);
  assert.equal((await req("/rpc/other/x")).status, 404);
  assert.equal(seen.length, 0);
});

test("rpc proxy: EVM JSON-RPC passes read methods only, single or batched", async () => {
  seen.length = 0;
  const call = (m) => JSON.stringify({ jsonrpc: "2.0", id: 1, method: m, params: [] });
  for (const m of ["eth_call", "eth_getCode", "eth_chainId", "eth_blockNumber"]) assert.equal((await req("/rpc/evm", { method: "POST", body: call(m) })).status, 200, m);
  assert.equal(seen.length, 4);
  assert.equal(seen[0].body, call("eth_call"));
  for (const m of ["eth_sendRawTransaction", "eth_sendTransaction", "personal_unlockAccount", "debug_traceTransaction"]) assert.equal((await req("/rpc/evm", { method: "POST", body: call(m) })).status, 403, m);
  assert.equal((await req("/rpc/evm", { method: "POST", body: `[${call("eth_call")},${call("eth_sendRawTransaction")}]` })).status, 403);
  assert.equal((await req("/rpc/evm", { method: "POST", body: `[${call("eth_call")},${call("eth_chainId")}]` })).status, 200);
  assert.equal((await req("/rpc/evm", { method: "POST", body: "not json" })).status, 400);
  assert.equal((await req("/rpc/evm", { method: "POST", body: "[]" })).status, 400);
  assert.equal((await req("/rpc/evm")).status, 405);
  assert.equal((await req("/rpc/evm/x", { method: "POST", body: call("eth_call") })).status, 404);
  assert.equal(seen.length, 5);
});

test("rpc proxy: request and response sizes are capped", async () => {
  const huge = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: ["x".repeat(2000)] });
  assert.equal((await req("/rpc/evm", { method: "POST", body: huge })).status, 413);
  const big = await req("/rpc/rest/big");
  assert.equal(big.status, 502);
  assert.doesNotMatch(big.body, /xxxx/);
});

test("rpc proxy: a client over the per-minute budget gets 429", async () => {
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await req("/rpc/rest/x", { port: limited.port, headers: { "x-forwarded-for": "203.0.113.7" } })).status);
  assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  // another client still has its budget
  assert.equal((await req("/rpc/rest/x", { port: limited.port, headers: { "x-forwarded-for": "203.0.113.8" } })).status, 200);
});

test("/api/board reads the board timer's fresh snapshot when it exists, else the committed evidence", () => {
  const fresh = path.join(site, "network-board.json");
  assert.match(boardFile(fresh), /evidence\/network-board\.json$/);
  assert.match(boardFile(undefined), /evidence\/network-board\.json$/);
  writeFileSync(fresh, JSON.stringify({ rows: [] }));
  assert.equal(boardFile(fresh), fresh);
});

test("rpc proxy: the EVM upstream gets only the checked fields, re-serialised (no case or duplicate-key smuggling)", async () => {
  const smuggles = [
    '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","Method":"eth_sendRawTransaction","params":["0x00"]}',
    '{"jsonrpc":"2.0","id":1,"METHOD":"eth_sendRawTransaction","method":"eth_chainId","params":[]}',
    '{"jsonrpc":"2.0","id":1,"method":"eth_sendRawTransaction","method":"eth_chainId","params":[]}',
    '[{"jsonrpc":"2.0","id":1,"method":"eth_call","mEthod":"eth_sendRawTransaction","params":[]},{"jsonrpc":"2.0","id":2,"method":"eth_chainId","params":[]}]',
  ];
  for (const body of smuggles) {
    seen.length = 0;
    const r = await req("/rpc/evm", { method: "POST", body });
    assert.ok(r.status === 200 || r.status === 403 || r.status === 400, body);
    for (const s of seen) {
      assert.doesNotMatch(s.body, /sendRawTransaction/i, body);
      const calls = [].concat(JSON.parse(s.body));
      for (const c of calls) assert.deepEqual(Object.keys(c).sort(), ["id", "jsonrpc", "method", "params"], body);
    }
  }
  // a key that case-folds onto a JSON-RPC field but is not spelled exactly is refused outright
  assert.equal((await req("/rpc/evm", { method: "POST", body: smuggles[0] })).status, 400);
  assert.equal((await req("/rpc/evm", { method: "POST", body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","Params":[]}' })).status, 400);
  // the shape is kept: one call stays an object, a batch stays an array
  seen.length = 0;
  await req("/rpc/evm", { method: "POST", body: '{"jsonrpc":"2.0","id":7,"method":"eth_chainId","params":[],"extra":1}' });
  assert.deepEqual(JSON.parse(seen[0].body), { jsonrpc: "2.0", id: 7, method: "eth_chainId", params: [] });
  seen.length = 0;
  await req("/rpc/evm", { method: "POST", body: '[{"jsonrpc":"2.0","id":1,"method":"eth_chainId"}]' });
  assert.ok(Array.isArray(JSON.parse(seen[0].body)));
});

test("rpc proxy: answers are always served as JSON, never as upstream HTML", async () => {
  const r = await req("/rpc/rest/html");
  assert.equal(r.status, 200);
  assert.match(r.headers["content-type"], /^application\/json/);
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.match(r.headers["content-security-policy"] ?? "", /default-src 'none'/);
});

test("rpc proxy: a CometBFT route is one plain segment; encoded slashes and sub-paths are refused", async () => {
  seen.length = 0;
  for (const p of ["/rpc/tm/status/..%2Fnet_info", "/rpc/tm/status%2F..%2Fnet_info", "/rpc/tm/status/x", "/rpc/tm/status%5Cnet_info", "/rpc/tm/status%2f"]) {
    const r = await req(p);
    assert.ok(r.status === 403 || r.status === 400, `${p} → ${r.status}`);
  }
  assert.equal(seen.length, 0);
  assert.equal((await req("/rpc/tm/status")).status, 200);
});
