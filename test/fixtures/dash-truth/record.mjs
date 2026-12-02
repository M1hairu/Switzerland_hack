// Records the QoreChain REST answers the public dashboard reads for bergwacht-1 (#187), into
// chain.json.gz next to this file. Run from the repo root, against the live testnet:
//
//   d=$(mktemp -d) && BERGWACHT_DIR=$d BERGWACHT_ROLLUP=bergwacht-1 FIXTURE_RECORD=1 \
//     FIXTURE_FILE=test/fixtures/dash-truth/chain.json.gz \
//     node --import ./test/fixtures/web-verify/fetch-fixture.mjs test/fixtures/dash-truth/record.mjs
//
// It asks the public app for /api/overview twice (a cold and a warm sync), so every URL either
// path takes is in the recording. test/server-truth.test.mjs answers from it offline.
import http from "node:http";

const { createApp } = await import("../../../src/server.mjs");
const app = createApp({ publicMode: true });
const server = await new Promise((r) => { const s = http.createServer(app).listen(0, "127.0.0.1", () => r(s)); });
// node:http, not fetch: the recording fetch must only ever see chain URLs
const get = (p) => new Promise((resolve, reject) => http.get({ host: "127.0.0.1", port: server.address().port, path: p }, (res) => {
  let body = ""; res.on("data", (c) => (body += c)); res.on("end", () => resolve({ status: res.statusCode, body }));
}).on("error", reject));
for (let i = 0; i < 2; i++) { const r = await get("/api/overview"); console.log(r.status, r.body.slice(0, 300)); }
server.close();
