// Recorded QoreChain REST responses for the offline web-verify tests (#150).
//
// The recording is a gzipped JSON map "<path?query>" -> { status, body } of every GET the CLI
// (`bergwacht verify` / `check-ticket`) and the browser verifier made against the testnet REST
// endpoint. Used two ways:
//   - as a preload:  FIXTURE_FILE=<file.json.gz> node --import ./fetch-fixture.mjs bin/bergwacht.mjs …
//     replays (or, with FIXTURE_RECORD=1, records from the live chain and merges into the file);
//   - as a module:   fixtureFetch(load(file)) is a fetch that answers from the recording.
// An unrecorded URL throws, so a test can never fall through to the network.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";

const keyOf = (url) => { const u = new URL(url); return `${u.pathname}${u.search}`; };

export function load(file) {
  return existsSync(file) ? JSON.parse(gunzipSync(readFileSync(file)).toString("utf8")) : {};
}

export function save(file, map) {
  const sorted = Object.fromEntries(Object.entries(map).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(file, gzipSync(Buffer.from(JSON.stringify(sorted)), { level: 9 }));
}

export function fixtureFetch(map) {
  return async (url) => {
    const hit = map[keyOf(String(url))];
    if (!hit) throw new TypeError(`fixture: no recorded response for ${keyOf(String(url))}`);
    return new Response(JSON.stringify(hit.body), { status: hit.status, headers: { "content-type": "application/json" } });
  };
}

export function recordingFetch(map, real = globalThis.fetch) {
  return async (url, init) => {
    const res = await real(url, init);
    const text = await res.clone().text();
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    map[keyOf(String(url))] = { status: res.status, body };
    return res;
  };
}

if (process.env.FIXTURE_FILE) {
  const file = process.env.FIXTURE_FILE;
  const map = load(file);
  if (process.env.FIXTURE_RECORD) {
    globalThis.fetch = recordingFetch(map);
    process.on("exit", () => save(file, map));
  } else {
    globalThis.fetch = fixtureFetch(map);
  }
}
