// #287 the dashboard's numbers count up: pure helpers (parse, format, ease, tween, plan) and the
// stat() renderer's contract (final value in the accessible layer, no DOM write on an identical poll).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function boot({ motion = true, raf = true } = {}) {
  const els = new Map(), writes = [], animated = [], frames = [];
  const el = (id) => {
    if (!els.has(id)) {
      const kids = {};
      let inner = "";
      els.set(id, {
        id, offsetWidth: 100, textContent: "", style: {}, attrs: {},
        classList: { toggle() {}, remove() {}, add() {}, contains: () => false },
        querySelector: (s) => kids[s] ?? (kids[s] = { textContent: "", style: {} }),
        closest: () => el("x-closest"), setAttribute(k, v) { this.attrs[k] = v; },
        get innerHTML() { return inner; },
        set innerHTML(v) { inner = v; writes.push([id, v]); },
        animate(k, o) { animated.push({ id, k, o }); return { cancel() {} }; },
      });
    }
    return els.get(id);
  };
  const g = {
    document: { getElementById: el }, matchMedia: () => ({ matches: motion }),
    setInterval() {}, console, fetch: () => new Promise(() => {}),
  };
  if (raf) { g.requestAnimationFrame = (fn) => frames.push(fn) && frames.length; g.cancelAnimationFrame = () => {}; }
  const ctx = vm.createContext(g);
  vm.runInContext(script, ctx);
  const run = (code) => vm.runInContext(`JSON.stringify(${code})`, ctx);
  return { ctx, el, writes, animated, frames, run, j: (c) => JSON.parse(run(c)) };
}

test("#287 parseStat/formatStat round-trip: decimals, thousands separators, 'of' pairs, units", () => {
  const { ctx } = boot();
  const rt = (s) => vm.runInContext(`formatStat(parseStat(${JSON.stringify(s)}))`, ctx);
  for (const s of ["8.45", "1,000", "39 of 39", "15 / 15", "9,900 QOR", "–", "unknown", "0.5 QOR", "1000"]) assert.equal(rt(s), s);
  const p = vm.runInContext(`parseStat("39 of 39")`, ctx);
  assert.deepEqual(Array.from(p.nums, (n) => n.v), [39, 39]);
  assert.equal(vm.runInContext(`parseStat("8.45").nums[0].dec`, ctx), 2);
  assert.equal(vm.runInContext(`parseStat("–").nums.length`, ctx), 0);
});

test("#287 formatStat keeps the final shape while counting: fixed decimals, separators", () => {
  const { ctx } = boot();
  const f = (s, vals) => vm.runInContext(`formatStat(parseStat(${JSON.stringify(s)}), ${JSON.stringify(vals)})`, ctx);
  assert.equal(f("8.45", [3.2]), "3.20");
  assert.equal(f("9,900 QOR", [1234.4]), "1,234 QOR");
  assert.equal(f("9,900 QOR", [12]), "12 QOR");
  assert.equal(f("39 of 39", [7.6, 39]), "8 of 39");
});

test("#287 easeOutCubic: 0 at 0, 1 at 1, fast start, clamped", () => {
  const { ctx } = boot();
  const e = (t) => vm.runInContext(`easeOutCubic(${t})`, ctx);
  assert.equal(e(0), 0); assert.equal(e(1), 1);
  assert.ok(Math.abs(e(0.5) - 0.875) < 1e-9);
  assert.equal(e(-1), 0); assert.equal(e(2), 1);
});

test("#287 tweenStat interpolates old -> new with easing, final at t=1, no-op shape mismatch", () => {
  const { ctx } = boot();
  const t = (a, b, x) => vm.runInContext(`tweenStat(${JSON.stringify(a)}, ${JSON.stringify(b)}, ${x})`, ctx);
  assert.equal(t("0", "100", 0), "0");
  assert.equal(t("0", "100", 0.5), "88");        // eased: 87.5 rounds to 88
  assert.equal(t("0", "100", 1), "100");
  assert.equal(t("2.00", "10.00", 1), "10.00");
  assert.equal(t("2.00", "10.00", 0.5), "9.00");
  assert.equal(t("–", "12", 0.3), "12");         // nothing to count from: final value at once
  assert.equal(t("1 of 2", "5", 0.3), "5");      // different shape: final value
  assert.equal(t("1,000", "3,000", 0.5), "2,750");
});

test("#287 statPlan: first render reveals, same text is a no-op, change counts, reduced motion sets", () => {
  const { ctx } = boot();
  const p = (prev, next, m) => vm.runInContext(`statPlan(${prev === undefined ? "undefined" : JSON.stringify(prev)}, ${JSON.stringify(next)}, ${m})`, ctx);
  assert.equal(p(undefined, "4", true), "reveal");
  assert.equal(p("4", "4", true), "none");
  assert.equal(p("4", "5", true), "change");
  assert.equal(p(undefined, "4", false), "set");
  assert.equal(p("4", "5", false), "set");
  assert.equal(p("4", "4", false), "none");
});

test("#287 stat(): the final value is in the accessible layer at once; the visual layer counts", () => {
  const { ctx, el, frames } = boot();
  vm.runInContext(`stat("s-escrow", "8.45", { unit: "QOR" })`, ctx);
  const html1 = el("s-escrow").innerHTML;
  assert.match(html1, /class="sr">8\.45 QOR</);
  assert.match(html1, /aria-hidden="true"/);
  assert.match(html1, /<small>QOR<\/small>/);
  assert.ok(frames.length > 0, "a frame is scheduled");
});

test("#287 stat(): an identical poll writes nothing and schedules nothing", () => {
  const { ctx, writes, frames, animated } = boot();
  vm.runInContext(`stat("s-final", "10")`, ctx);
  const w = writes.length, f = frames.length, a = animated.length;
  vm.runInContext(`stat("s-final", "10")`, ctx);
  assert.equal(writes.length, w); assert.equal(frames.length, f); assert.equal(animated.length, a);
});

test("#287 stat(): a changed value animates again (glow), unchanged does not", () => {
  const { ctx, animated } = boot();
  vm.runInContext(`stat("s-final", "10")`, ctx);
  const a = animated.length;
  vm.runInContext(`stat("s-final", "11")`, ctx);
  assert.ok(animated.length > a);
});

test("#287 reduced motion: final values at once, no animation, no frames", () => {
  const { ctx, el, frames, animated } = boot({ motion: false });
  vm.runInContext(`stat("s-bond", "9,900 QOR")`, ctx);
  assert.match(el("s-bond").innerHTML, /9,900 QOR/);
  assert.deepEqual(animated, []); assert.deepEqual(frames, []);
});

test("#287 no requestAnimationFrame: final values at once (the other vm tests rely on this)", () => {
  const { ctx, el } = boot({ raf: false });
  vm.runInContext(`stat("s-bond", "9,900 QOR")`, ctx);
  assert.match(el("s-bond").innerHTML, /9,900 QOR/);
});

test("#287 frames end exactly on the final text", () => {
  const { ctx, el, frames } = boot();
  vm.runInContext(`stat("s-escrow", "8.45", { unit: "QOR" })`, ctx);
  for (let i = 0, t = 0; i < 200 && frames.length; i++, t += 50) frames.shift()(t);
  const n = el("s-escrow").querySelector(".n");
  assert.equal(n.textContent, "8.45");
});

test("#287 the page wires the stats, tabular figures and a screen-reader layer", () => {
  assert.match(html, /stat\("s-rejected"/); assert.match(html, /stat\("s-final"/);
  assert.match(html, /stat\("s-escrow"/); assert.match(html, /stat\("s-bond"/);
  assert.match(html, /stat\("s-inbox"/); assert.match(html, /stat\("s-cover"/); assert.match(html, /stat\("s-stake"/);
  assert.match(html, /font-variant-numeric: lining-nums tabular-nums/);
  assert.match(html, /\.sr \{[^}]*clip/);
});

test("#287 stat-row values hold their final width while counting (labels do not shift)", () => {
  const { ctx, el } = boot();
  vm.runInContext(`stat("s-bond", "9,900 QOR", { hold: true })`, ctx);
  assert.equal(el("s-bond").style.minWidth, "9ch");
  vm.runInContext(`stat("s-final", "10")`, ctx);
  assert.equal(el("s-final").style.minWidth, undefined);
});
