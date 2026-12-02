// Preloaded with `node --import` by test/check-status.test.mjs: replaces fetch, no network.
//   FAKE_FETCH=down      every request throws a DNS failure
//   FAKE_FETCH=notfound  node_info 200, everything else 404
//   FAKE_FETCH=query500  node_info 200, everything else 500
const mode = process.env.FAKE_FETCH;
const reply = (status) => ({ ok: status < 400, status, statusText: String(status), json: async () => ({}), text: async () => "" });
globalThis.fetch = async (url) => {
  if (mode === "down") throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }) });
  if (String(url).endsWith("/cosmos/base/tendermint/v1beta1/node_info")) return reply(200);
  return reply(mode === "query500" ? 500 : 404);
};
