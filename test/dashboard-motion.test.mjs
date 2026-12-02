// #260 the dashboard's motion rules and the two guards behind them: an identical poll keeps the
// rendered elements, a late response from the previous inbox view is dropped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const verify = readFileSync(new URL("../web/verify.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../web/brand.css", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function boot(motion = true) {
  const els = new Map(), writes = [], animated = [], pending = [];
  const el = (id) => {
    if (!els.has(id)) {
      let inner = "";
      els.set(id, {
        id, offsetWidth: 100, textContent: "", style: {}, onclick: null,
        classList: { toggle() {}, remove() {}, add() {}, contains: () => false },
        querySelector: () => null, closest: () => el("x-closest"),
        get innerHTML() { return inner; },
        set innerHTML(v) { inner = v; writes.push([id, v]); },
        animate() { animated.push(id); },
      });
    }
    return els.get(id);
  };
  const ctx = vm.createContext({
    document: { getElementById: el }, matchMedia: () => ({ matches: motion }),
    setInterval() {}, console,
    fetch: (url) => new Promise((resolve) => pending.push({ url, resolve: (body) => resolve({ json: async () => body }) })),
  });
  vm.runInContext(script, ctx);
  return { ctx, el, writes, animated, pending };
}
const flush = () => new Promise((r) => setImmediate(r));
const inboxBody = (type) => ({ rows: [{ type: "l2", kind: "transfer", amount: 1, nonce: 1, txHash: type, poster: "p", owner: type }], coverage: { sealed: 0, bare: 0 } });

test("#260 an identical repeated poll keeps the rendered elements; changed data repaints and animates", () => {
  const { ctx, el, writes, animated } = boot(true);
  vm.runInContext(`paint("s-final", "3")`, ctx);
  vm.runInContext(`paint("s-final", "3")`, ctx);
  assert.equal(writes.filter(([id]) => id === "s-final").length, 1, "same html is not written twice");
  assert.equal(animated.length, 1);
  vm.runInContext(`paint("s-final", "4")`, ctx);
  assert.equal(el("s-final").innerHTML, "4");
  assert.equal(animated.length, 2);
});

test("#260 reduced motion: no element animation from paint", () => {
  const { ctx, el, animated } = boot(false);
  vm.runInContext(`paint("s-final", "3")`, ctx);
  assert.equal(el("s-final").innerHTML, "3");
  assert.deepEqual(animated, []);
});

test("#260 a late inbox response from the previous view is ignored", async () => {
  const { ctx, el, pending } = boot(true);
  pending.length = 0;
  vm.runInContext(`loadInbox().catch(() => {})`, ctx); // public view, stays in flight
  assert.match(pending[0].url, /view=public/);
  vm.runInContext(`$("v-auditor").onclick()`, ctx); // switch view
  const auditor = pending.find((p) => /view=auditor/.test(p.url));
  assert.ok(auditor);
  auditor.resolve(inboxBody("AUDITOR"));
  await flush();
  assert.match(el("inbox").innerHTML, /AUDITOR/);
  pending[0].resolve(inboxBody("PUBLIC")); // the old view answers late
  await flush();
  assert.match(el("inbox").innerHTML, /AUDITOR/);
  assert.doesNotMatch(el("inbox").innerHTML, /PUBLIC/);
});

test("#260 an older poll of the same view cannot overwrite a newer answer", async () => {
  const { ctx, el, pending } = boot(true);
  pending.length = 0;
  vm.runInContext(`loadInbox().catch(() => {})`, ctx);
  vm.runInContext(`loadInbox().catch(() => {})`, ctx);
  pending[1].resolve(inboxBody("NEW"));
  await flush();
  pending[0].resolve(inboxBody("OLD"));
  await flush();
  assert.match(el("inbox").innerHTML, /NEW/);
  assert.doesNotMatch(el("inbox").innerHTML, /OLD/);
});

test("#260 both pages gate their motion on prefers-reduced-motion", () => {
  assert.match(html, /@media \(prefers-reduced-motion: no-preference\)[\s\S]*animation: enter/);
  assert.match(css, /@media \(prefers-reduced-motion:no-preference\)\{[^}]*\.bracket\{transition/);
  assert.match(html, /const motion = matchMedia\("\(prefers-reduced-motion: no-preference\)"\)/);
  assert.match(verify, /const motion = matchMedia\("\(prefers-reduced-motion: no-preference\)"\)/);
  assert.match(verify, /if \(motion\.matches\) \{\s*\$\("verdict"\)\.animate/);
  assert.match(verify, /behavior: motion\.matches \? "smooth" : "instant"/);
});

test("#260 the previous view answering before the new one is also dropped", async () => {
  const { ctx, el, pending } = boot(true);
  pending.length = 0;
  vm.runInContext(`loadInbox().catch(() => {})`, ctx);
  vm.runInContext(`$("v-auditor").onclick()`, ctx);
  pending[0].resolve(inboxBody("PUBLIC"));
  await flush();
  assert.doesNotMatch(el("inbox").innerHTML, /PUBLIC/);
  pending[1].resolve(inboxBody("AUDITOR"));
  await flush();
  assert.match(el("inbox").innerHTML, /AUDITOR/);
});
