// Record every take of the demo video (#154) with Playwright's recordVideo, 1920×1080, 30 fps.
//   PW=<path to playwright/index.mjs> node media/video/record.mjs [take …]   (all takes by default)
// Takes and their lengths come from media/video/SHOTS.md. Browser takes run against the LIVE site
// (BERGWACHT_LIVE) and, for the auditor view, the dashboard run locally with the owner's keys
// (BERGWACHT_LOCAL, default http://127.0.0.1:8795). Terminal takes replay real captured output in
// media/video/term.html. Output: media/out/video-work/<take>.webm + <take>.json ({ start }) and one
// caption PNG per shot. Playwright is not a dependency of the repo: install it anywhere, point PW at it.
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseShots } from "./shots.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const WORK = process.env.VIDEO_WORK ?? path.join(ROOT, "media/out/video-work");
const LIVE = process.env.BERGWACHT_LIVE ?? "https://bergwacht.nedovost.org";
const LOCAL = process.env.BERGWACHT_LOCAL ?? "http://127.0.0.1:8795";
const { chromium } = await import(process.env.PW ?? "playwright");
mkdirSync(WORK, { recursive: true });

const shots = parseShots(readFileSync(path.join(HERE, "SHOTS.md"), "utf8"));
const takes = [];
for (const s of shots) {
  let t = takes.find((x) => x.name === s.take);
  if (!t) takes.push((t = { name: s.take, seconds: 0 }));
  t.seconds += s.seconds;
}

// A cached Chromium when Playwright's own build is not downloaded (CHROME overrides).
function chromePath() {
  if (process.env.CHROME) return process.env.CHROME;
  const dir = path.join(os.homedir(), ".cache/ms-playwright");
  if (!existsSync(dir)) return undefined;
  const c = readdirSync(dir).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()
    .map((d) => path.join(dir, d, "chrome-linux64/chrome")).find((p) => existsSync(p));
  return c;
}
const browser = await chromium.launch({ executablePath: chromePath(), args: ["--font-render-hinting=none", "--disable-lcd-text"] });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const file = (rel) => pathToFileURL(path.join(HERE, rel)).href;
const capture = (rel) => readFileSync(path.join(ROOT, rel), "utf8");
const lines = (text, from, to) => text.split("\n").slice(from, to).join("\n");

// Browser takes: a 1920×1080 page zoomed 1.875× (CSS zoom), so the site lays out as on a 1024-px
// screen and is recorded at full resolution (Chromium's screencast ignores deviceScaleFactor). The
// site's own narrow-screen @media rules are applied as they would be at that width.
const Z = 1.875;
const ZOOM = `
addEventListener("DOMContentLoaded", () => {
  if (!location.protocol.startsWith("http")) return;
  document.documentElement.style.zoom = "${Z}";
  for (const sh of document.styleSheets) for (const r of [...sh.cssRules])
    if (r instanceof CSSMediaRule && /max-width:\\s*(1100|1500)px/.test(r.conditionText))
      for (const x of r.cssRules) sh.insertRule(x.cssText, sh.cssRules.length);
});`;

// A visible cursor for headless Chromium, and a gold ring on click; sized and placed in screen pixels.
const CURSOR = `
addEventListener("DOMContentLoaded", () => {
  const z = () => parseFloat(document.documentElement.style.zoom) || 1;
  const c = document.createElement("div");
  c.id = "__cur";
  c.innerHTML = '<svg width="26" height="37" viewBox="0 0 17 24"><path d="M1.5 1.5 L1.5 19.5 L6 15.2 L9.2 22.4 L12 21.2 L8.9 14.2 L15 14.2 Z" fill="#ece6d8" stroke="#05070d" stroke-width="1.2" stroke-linejoin="round"/></svg>';
  Object.assign(c.style, { position: "fixed", left: "-80px", top: "-80px", zIndex: 2147483647, pointerEvents: "none", filter: "drop-shadow(0 3px 6px rgba(0,0,0,.65))" });
  document.documentElement.appendChild(c);
  const place = (el, x, y) => { el.style.zoom = String(1 / z()); el.style.left = x + "px"; el.style.top = y + "px"; };
  addEventListener("mousemove", (e) => place(c, (window.__px ?? e.clientX) - 2, (window.__py ?? e.clientY) - 2), true);
  addEventListener("mousedown", (e) => {
    const r = document.createElement("div");
    Object.assign(r.style, { position: "fixed", width: "44px", height: "44px", border: "2px solid #E8B04B", borderRadius: "50%",
      zIndex: 2147483646, pointerEvents: "none", transition: "transform .55s ease-out, opacity .55s ease-out" });
    place(r, (window.__px ?? e.clientX) - 22, (window.__py ?? e.clientY) - 22);
    document.documentElement.appendChild(r);
    requestAnimationFrame(() => { r.style.transform = "scale(1.8)"; r.style.opacity = "0"; });
    setTimeout(() => r.remove(), 800);
  }, true);
});`;

/** Mouse and scroll moves with an ease-in-out curve, so nothing jumps. */
function rig(page) {
  const m = { x: 900, y: 650 };
  const glide = async (target, ms = 1200, { fx = 0.5, fy = 0.5 } = {}) => {
    let x, y;
    if (typeof target === "string") {
      const b = await page.locator(target).first().boundingBox();
      if (!b) throw new Error(`no box for ${target}`);
      x = b.x + b.width * fx; y = b.y + b.height * fy;
    } else ({ x, y } = target);
    const n = Math.max(2, Math.round(ms / 16)), x0 = m.x, y0 = m.y, t0 = Date.now();
    for (let i = 1; i <= n; i++) {
      const k = ease(i / n);
      await page.mouse.move(x0 + (x - x0) * k, y0 + (y - y0) * k);
      const due = t0 + (ms * i) / n - Date.now();
      if (due > 0) await sleep(due);
    }
    m.x = x; m.y = y;
  };
  const park = async (x, y) => { await page.mouse.move(x, y); m.x = x; m.y = y; };
  // scroll the window (sel = null) or an element to `top`, eased, in `ms`
  const scroll = (top, ms = 1400, sel = null) => page.evaluate(({ top, ms, sel }) => new Promise((res) => {
    const el = sel ? document.querySelector(sel) : document.scrollingElement;
    if (top === "max") top = el.scrollHeight - el.clientHeight;
    const from = el.scrollTop, t0 = performance.now();
    const e = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    const step = (now) => { const k = Math.min(1, (now - t0) / ms); el.scrollTop = from + (top - from) * e(k); k < 1 ? requestAnimationFrame(step) : res(); };
    requestAnimationFrame(step);
  }), { top, ms, sel });
  const docTop = (sel, off = 0) => page.evaluate(({ sel, off }) => Math.max(0, document.querySelector(sel).getBoundingClientRect().top + scrollY - off), { sel, off });
  // top of an inbox row by its sequence number, relative to the scrolling #inbox box
  const rowTop = (seq) => page.evaluate((seq) => {
    const box = document.getElementById("inbox");
    const row = [...box.querySelectorAll(".row")].find((r) => r.querySelector(".seq")?.textContent.trim() === `#${seq}`);
    const z = parseFloat(document.documentElement.style.zoom) || 1;
    return (row.getBoundingClientRect().top - box.getBoundingClientRect().top) / z + box.scrollTop - 8;
  }, seq);
  const rowSel = (seq) => `#inbox .row:has(> .seq:text-is("#${seq}"))`;
  return { glide, park, scroll, docTop, rowTop, rowSel };
}

const WEB = { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, frame: true };
const FULL = { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 };

/** Record one take: setup (not shown), then act(page, at) from t = 0 for `seconds`. */
async function record(take, opts, setup, act) {
  const { frame: _frame, ...ctxOpts } = opts;
  const ctx = await browser.newContext({ ...ctxOpts, colorScheme: "dark", reducedMotion: "no-preference",
    recordVideo: { dir: path.join(WORK, "raw"), size: { width: 1920, height: 1080 }, fps: 30 } });
  await ctx.addInitScript(ZOOM);
  await ctx.addInitScript(CURSOR);
  const page = await ctx.newPage();
  const t0 = Date.now();
  await setup(page);
  await sleep(400);
  const start = (Date.now() - t0) / 1000;
  const at = async (s) => { const due = t0 + (start + s) * 1000 - Date.now(); if (due > 0) await sleep(due); else if (due < -250) console.warn(`  ${take.name}: late by ${(-due / 1000).toFixed(2)} s at t=${s}`); };
  // Camera (#224, "as Recordly"): keyframes in screen pixels; assemble.mjs zooms the take toward
  // (x, y) by z over ms, eased. cam(selector | {x, y}, z, ms); camOut(ms) returns to the full frame.
  const cam = [];
  const now = () => (Date.now() - t0) / 1000 - start;
  page.cam = async (target, z = 1.6, ms = 900, { fx = 0.5, fy = 0.5 } = {}) => {
    let x, y;
    if (typeof target === "string") {
      const b = await page.locator(target).first().boundingBox();
      if (!b) throw new Error(`cam: no box for ${target}`);
      x = b.x + b.width * fx; y = b.y + b.height * fy;
    } else ({ x, y } = target);
    cam.push({ t: +now().toFixed(3), x: Math.round(x), y: Math.round(y), z, ms });
  };
  page.camOut = async (ms = 800) => { cam.push({ t: +now().toFixed(3), x: 960, y: 540, z: 1, ms }); };
  await act(page, at);
  await at(take.seconds + 0.8);
  const video = page.video();
  await ctx.close();
  const out = path.join(WORK, `${take.name}.webm`);
  await video.saveAs(out);
  // #231 review: a camera move after the take's end means the action happened after the cut (a slow
  // page): fail the take rather than ship a shot whose caption the picture never shows
  const over = cam.filter((k) => k.t + k.ms / 1000 > take.seconds + 0.3);
  if (over.length) throw new Error(`${take.name}: ${over.length} camera move(s) after the take's end (last at t=${over.at(-1).t}s of ${take.seconds}s): the page was slower than the timeline; record again`);
  writeFileSync(path.join(WORK, `${take.name}.json`), JSON.stringify({ start, seconds: take.seconds, cam, frame: Boolean(opts.frame) }));
  console.log(`  ${take.name}: ${take.seconds} s, starts at ${start.toFixed(2)} s → ${path.relative(ROOT, out)}`);
}

// ---- terminal takes: real output, typed and streamed by term.html ----
const term = (title, steps, camera) => async (take) => record(take, FULL,
  async (p) => { await p.goto(file("term.html")); await p.evaluate(() => document.fonts.ready); },
  async (p, at) => {
    const done = p.evaluate((s) => window.play(s), { title, steps });
    if (camera) await camera(p, at);
    await done;
  });
// wait until a terminal line containing `text` is on screen
const line = (p, text) => p.waitForFunction((t) => [...document.querySelectorAll(".ln")].some((l) => l.textContent.includes(t)), text, { timeout: 60000 });

const RECIPES = {
  "card-problem": (t) => card(t, "problem"),
  "card-fraud": (t) => card(t, "fraud"),
  "card-outro": (t) => card(t, "outro"),

  "term-pay": term("pay · testnet run", [{
    note: "media/captures/25-pay-rf.txt",
    cmd: 'bergwacht pay ana ben 0.03 --ref RF18539007547034 --memo "cheese order, Travel Rule demo"',
    out: lines(capture("media/captures/25-pay-rf.txt"), 0, 2), cps: 34, lineMs: 700,
  }], async (p, at) => {
    await line(p, "sealed:"); await sleep(300);
    await p.cam('.ln:has-text("sealed:")', 1.12, 1000, { fx: 0.5 });
    await at(9.5); await p.cam('.ln:has-text("ML-KEM-1024")', 1.12, 900, { fx: 0.5 });
  }),
  "term-fraud": term("cheat · watch · testnet run", [
    { note: "media/captures/22-cheat.txt", cmd: "bergwacht cheat", out: capture("media/captures/22-cheat.txt"), cps: 20, noteWait: 250, before: 250, enter: 250, think: 300, after: 350 },
    { note: "media/captures/24-cheat5.txt", cmd: "bergwacht cheat", out: capture("media/captures/24-cheat5.txt"), cps: 20, noteWait: 250, before: 250, enter: 250, think: 300, after: 350 },
    { note: "media/captures/23-race.txt", cmd: "bergwacht watch", cps: 20, noteWait: 250, before: 250, enter: 250, think: 300, lineMs: 240,
      out: capture("media/captures/23-race.txt").split("\n").filter((l) => /batch 5|fraud proof|already rejected|our fraud proof/.test(l)).join("\n") },
  ]),
  "term-settle": term("check-settlement · read-only, 2 Dec 2026", [{
    note: "media/video/live/check-settlement.txt · no key, no transaction",
    cmd: "bergwacht check-settlement bergwacht-1 0", out: capture("media/video/live/check-settlement.txt"), cps: 26, lineMs: 300, noteWait: 200, before: 200, think: 300,
  }]),
  "term-qday": term("qday · testnet run", [{
    note: "media/captures/05-qday.txt",
    cmd: "bergwacht qday", out: lines(capture("media/captures/05-qday.txt"), 1), cps: 14, lineMs: 330,
  }], async (p) => {
    await line(p, "Ana's balance"); await sleep(300);
    await p.cam('.ln:has-text("refused")', 1.1, 1000, { fx: 0.5 });
  }),
  "term-escape": term("watch · testnet run", [{
    note: "media/captures/28-escape-live.txt",
    cmd: "bergwacht watch", out: capture("media/captures/28-escape-live.txt"), cps: 14, lineMs: 380, before: 300,
  }]),

  // ---- today's evidence (#224): live chain read of the drill tx, the judge, the co-signer probe ----
  "term-drill": term("drill · live chain read, 2 Dec 2026", [
    { note: "evidence/atomic-drill-bergwacht-1-batch8.json · the drill: one tx, signed by our watchtower alone",
      cmd: "curl -s $REST/cosmos/tx/v1beta1/txs/4BEAC716…E7DE | jq '{code, height, messages, fraud_upheld}'",
      out: capture("media/video/live/drill-tx.txt"), cps: 40, lineMs: 120, noteWait: 300, before: 200, think: 500 },
  ], async (p, at) => {
    await line(p, "MsgChallengeBatch"); await sleep(300);
    await p.cam('.ln:has-text("MsgExec")', 1.75, 1000, { fx: 0.3 });
    await line(p, "msg_index"); await sleep(500);
    await p.cam('.ln:has-text("challenger")', 1.6, 1100, { fx: 0.35 });
    await at(11.0); await p.camOut(900);
  }),
  "term-judge": term("judge · read-only, 2 Dec 2026", [
    { note: "media/video/live/judge.txt · six checks against the chain, no key; rows and batch 8 shown",
      cmd: `node scripts/judge.mjs | grep -oE "^PASS +[0-9]\\. [A-Za-z-]+( [A-Za-z-]+)*|batch 8:[^;]*|^chain: .*"`,
      out: capture("media/video/live/judge-rows.txt"), cps: 70, lineMs: 220, noteWait: 250, before: 200, think: 600 },
  ], async (p) => {
    // v2 (#231): the camera lands on the batch-8 line as soon as it is printed, so row 4's
    // "(OUR watchtower)" is on screen for most of the shot
    await line(p, "OUR watchtower"); await sleep(200);
    await p.cam('.ln:has-text("OUR watchtower")', 1.12, 1000, { fx: 0.5 });
  }),
  "term-cosigner": term("co-signer probe · testnet, 2 Dec 2026", [
    { note: "evidence/cosigner-probe.json · Mallory's hybrid tx with Ana's stolen classical key as a second signer",
      cmd: "jq '{outcome, victimBalance}' evidence/cosigner-probe.json", out: capture("media/video/live/cosigner.txt"), cps: 34, lineMs: 160, noteWait: 300, before: 200, think: 300 },
  ], async (p) => {
    await line(p, "victimBalance"); await sleep(200);
    await p.cam('.ln:has-text("code 21")', 1.12, 1000, { fx: 0.5 });
  }),

  "web-bundle": (take) => record(take, WEB, async (p) => {
    await p.goto(LIVE + "/verify.html", { waitUntil: "networkidle" });
    await p.evaluate(() => document.fonts.ready);
    p.r = rig(p); await p.r.scroll(await p.r.docTop("h1", 60), 1); await p.r.park(1310, 640);
  }, async (p, at) => {
    const r = p.r;
    await at(0.3); await r.glide('button[data-file="proof-bundle-bergwacht-1-batch8.json"]', 1300);
    await p.cam('button[data-file="proof-bundle-bergwacht-1-batch8.json"]', 1.5, 900);
    await at(1.8); await p.mouse.down(); await p.mouse.up();
    await p.waitForFunction(() => document.getElementById("verdict").textContent === "VALID", null, { timeout: 60000 });
    await p.camOut(700);
    await at(3.2); await r.scroll(await r.docTop("#out", 34), 1300);
    await at(4.6); await r.glide("#verdict", 900); await p.cam("#verdict", 1.6, 900);
    await at(6.3); await p.camOut(600); await r.scroll(await r.docTop("#checks", 131), 1300);
    await at(7.8); await r.glide('#checks tr:has-text("chain") td:nth-child(2)', 900, { fx: 0.25 });
    await p.cam('#checks tr:has-text("chain")', 1.45, 900, { fx: 0.35 });
    await at(9.3); await p.camOut(600); await r.scroll(await r.docTop("#out", 34), 1000);
    await at(10.2); await r.glide("#flip", 700);
    await at(10.9); await p.mouse.down(); await p.mouse.up();
    await p.waitForFunction(() => document.getElementById("verdict").textContent === "NOT VALID", null, { timeout: 60000 });
    await p.cam("#verdict", 1.6, 900);
  }),

  // ---- browser takes ----
  "web-public": (take) => record(take, WEB, async (p) => {
    await p.goto(LIVE + "/", { waitUntil: "networkidle" });
    await p.waitForSelector("#inbox .row .seq");
    const r = rig(p); p.r = r;
    await r.scroll(await r.docTop("section.inbox", 26), 1);
    await r.scroll(await r.rowTop(26), 1, "#inbox");
    await r.park(1160, 880);
  }, async (p, at) => {
    const r = p.r;
    await at(0.3); await r.glide("#v-public", 1300);
    await at(2.0); await r.scroll(await r.rowTop(24), 1800, "#inbox");
    await at(4.0); await r.glide(`${r.rowSel(23)} > div:nth-child(3)`, 1300, { fx: 0.3, fy: 0.25 });
    await at(4.2); await p.cam(`${r.rowSel(23)} > div:nth-child(3)`, 1.55, 1000, { fx: 0.5 });
    await at(5.6); await r.glide(`${r.rowSel(23)} > div:nth-child(3)`, 1900, { fx: 0.75, fy: 0.85 });
  }),

  "web-auditor": (take) => record(take, WEB, async (p) => {
    await p.goto(LOCAL + "/", { waitUntil: "networkidle" });
    await p.waitForSelector("#inbox .row .seq");
    await p.click("#v-auditor"); await p.waitForSelector("#inbox .row:has(> .seq:text-is('#23')) >> text=RF18539007547034");
    await p.click("#v-public"); await p.waitForFunction(() => !/RF18539007547034/.test(document.getElementById("inbox").textContent));
    const r = rig(p); p.r = r;
    await r.scroll(await r.docTop("section.inbox", 26), 1);
    await r.scroll(await r.rowTop(24), 1, "#inbox");
    await r.park(1050, 900);
  }, async (p, at) => {
    const r = p.r;
    await at(0.3); await r.glide("#v-auditor", 1500);
    await at(2.1); await p.mouse.down(); await p.mouse.up();
    await p.waitForSelector("#inbox >> text=RF18539007547034", { timeout: 15000 });
    await r.scroll(await r.rowTop(24), 1, "#inbox");
    await at(4.0); await r.scroll(await r.rowTop(23), 1500, "#inbox");
    await at(5.7); await r.glide("#inbox >> text=RF18539007547034", 1300, { fx: 0.2 });
    await at(7.3); await r.glide("#inbox >> text=cheese order, Travel Rule demo", 1600, { fx: 0.8 });
  }),

  // rows are newest first; a rejected root sits under the finalized batch of the same index
  "web-batches": (take) => record(take, WEB, async (p) => {
    await p.goto(LIVE + "/", { waitUntil: "networkidle" });
    await p.waitForSelector("#batches tr td");
    await p.waitForSelector("#events .ev");
    const r = rig(p); p.r = r;
    await r.scroll(await r.docTop("section.batches", 19), 1);
    await r.park(1300, 225);
  }, async (p, at) => {
    const r = p.r;
    const rej = (n) => `#batches tr:has(td:text-is("${n}")):has-text("rejected") td:nth-child(2)`;
    await at(0.2); await r.glide(rej(8), 1300, { fx: 0.3 }); await p.cam(rej(8), 1.5, 900, { fx: 0.6 });
    await at(1.9); await r.glide(rej(5), 1000, { fx: 0.3 }); await p.camOut(800);
    await at(2.6); await r.glide(rej(2), 600, { fx: 0.3 });
    await at(3.2); await r.scroll("max", 1200, "section.batches .scroll");
    await at(4.5); await r.glide(rej(1), 900, { fx: 0.3 });
    await at(5.6); await r.scroll(await r.docTop("section.events", 19), 1500);
    await at(7.2); await r.glide("#events .ev >> nth=0", 1600, { fx: 0.55, fy: 0.3 });
  }),

  "web-watchlog": (take) => record(take, WEB, async (p) => {
    await p.goto(LIVE + "/", { waitUntil: "networkidle" });
    await p.waitForSelector("#batches tr td");
    await p.waitForSelector("#parties tr td");
    const r = rig(p); p.r = r;
    await r.scroll(await r.docTop("section.batches", 19), 1);
    await r.park(1420, 260);
  }, async (p, at) => {
    const r = p.r;
    // batches 7, 6, 4, 3: submitted by the watcher, unanchored, finalized
    const fin = (n) => `#batches tr:has(td:text-is("${n}")):has-text("final") td:nth-child(2)`;
    for (const [t, n] of [[0.2, 7], [1.0, 6], [1.8, 4], [2.6, 3]]) { await at(t); await r.glide(fin(n), 700, { fx: 0.45 }); }
    await at(3.6); await r.scroll("max", 1500);
    await at(5.0); await r.glide("#parties tr:has-text('watcher') td:last-child", 1200, { fx: 0.45 });
    await p.cam("#parties tr:has-text('watcher')", 1.5, 900);
  }),

  "web-ticket": (take) => record(take, WEB, async (p) => {
    // the flip comes at the start of 06c: the re-check reads the chain again (~6 s), #231
    await p.goto(LIVE + "/verify.html", { waitUntil: "networkidle" });
    await p.evaluate(() => document.fonts.ready);
    p.r = rig(p); await p.r.park(1420, 640);
  }, async (p, at) => {
    const r = p.r;
    // the restyled page opens on its ridge header; the sample buttons sit just under the fold
    await at(0.3); await r.scroll(await r.docTop("h1", 60), 1300);
    await at(1.8); await r.glide('button[data-file="ticket-bergwacht-1-23.json"]', 1300);
    await at(3.4); await p.mouse.down(); await p.mouse.up();
    await p.waitForFunction(() => document.getElementById("verdict").textContent === "VALID", null, { timeout: 30000 });
    await at(4.6); await r.scroll(await r.docTop("#out", 34), 1300);
    await at(6.0); await r.glide("#verdict", 900); await p.cam("#verdict", 1.6, 900);
    await at(7.4); await p.camOut(600);
    await at(7.9); await r.scroll(await r.docTop("#checks", 131), 1300);
    await at(9.3); await r.glide("#checks tr:nth-child(1) td:nth-child(2)", 600, { fx: 0.25 });
    await at(10.0); await r.glide("#checks tr:nth-child(6) td:nth-child(2)", 1500, { fx: 0.25 });
    await at(11.6); await r.scroll(await r.docTop("#out", 34), 1100);
    await at(12.4); await r.glide("#flip", 700);
    await at(13.2); await p.mouse.down(); await p.mouse.up();
    await p.waitForFunction(() => document.getElementById("verdict").textContent === "NOT VALID", null, { timeout: 30000 });
    await p.cam("#verdict", 1.6, 900);
  }),

  "web-receipt": (take) => record(take, WEB, async (p) => {
    await p.goto(LIVE + "/verify.html", { waitUntil: "networkidle" });
    await p.evaluate(() => document.fonts.ready);
    p.r = rig(p); await p.r.scroll(await p.r.docTop("h1", 60), 1); await p.r.park(1310, 640);
  }, async (p, at) => {
    const r = p.r;
    await at(0.3); await r.glide('button[data-file="receipt-bergwacht-1-batch0.json"]', 1300);
    await at(1.7); await p.mouse.down(); await p.mouse.up();
    await p.waitForFunction(() => document.getElementById("verdict").textContent === "VALID", null, { timeout: 30000 });
    await at(3.0); await r.scroll(await r.docTop("#out", 34), 1200);
    await at(4.3); await r.glide("#flip", 1000);
    await at(5.5); await p.mouse.down(); await p.mouse.up();
    await p.waitForFunction(() => document.getElementById("verdict").textContent === "NOT VALID", null, { timeout: 30000 });
    await at(6.8); await r.glide("#verdict", 1000);
  }),

  "web-board": (take) => record(take, WEB, async (p) => {
    await p.goto(LIVE + "/", { waitUntil: "networkidle" });
    await p.waitForSelector("#batches tr td");
    const r = rig(p); p.r = r;
    await r.scroll(await r.docTop("nav.tabs", 30), 1);
    await r.park(975, 790);
  }, async (p, at) => {
    const r = p.r;
    await at(0.3); await r.glide("#t-board", 1400);
    await at(1.9); await p.mouse.down(); await p.mouse.up();
    await p.waitForSelector("#board tr td");
    await at(3.0); await r.glide("#board tr:has-text('bergwacht-1') td:last-child", 1400, { fx: 0.15 });
    await p.cam("#board tr:has-text('bergwacht-1')", 1.4, 1000);
    await at(4.5); await p.camOut(700);
    await at(4.6); await r.scroll(await r.docTop("section.board", 19), 1500);
    await at(6.2); await r.scroll(240, 2000, "section.board .scroll");
    await at(8.3); await r.glide("#board tr:nth-child(9) td:last-child", 1400, { fx: 0.15 });
  }),
};

async function card(take, id) {
  return record(take, FULL,
    async (p) => { await p.goto(file("card.html") + "#" + id); await p.evaluate(() => document.fonts.ready); await sleep(300); },
    async (p) => { await p.evaluate(() => document.body.classList.add("go")); });
}

/** One transparent PNG per shot with a caption: the lower-third assemble.mjs burns in. */
async function captions() {
  const page = await browser.newPage(FULL);
  for (const s of shots) {
    if (!s.caption) continue;
    const kicker = s.kicker && s.kicker !== "—" ? s.kicker : "";
    await page.goto(file("caption.html") + `?shot=${s.id}#` + encodeURIComponent(`${kicker}|${s.caption}`));
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(WORK, `cap-${s.id}.png`), omitBackground: true });
  }
  await page.close();
  console.log(`  captions: ${shots.filter((s) => s.caption).length} PNGs`);
}

/** #224: the backdrop and the window mask that browser takes are framed with (media/video/frame.html). */
async function frameAssets() {
  const page = await browser.newPage(FULL);
  for (const k of ["bg", "mask"]) {
    await page.goto(file("frame.html") + "#" + k);
    await page.evaluate(() => document.fonts.ready);
    await sleep(200);
    await page.screenshot({ path: path.join(WORK, `frame-${k}.png`), omitBackground: k === "mask" });
  }
  await page.close();
  console.log("  frame: frame-bg.png, frame-mask.png");
}

const want = process.argv.slice(2);
if (!want.length || want.includes("captions")) { await captions(); await frameAssets(); }
for (const t of takes) {
  if (want.length && !want.includes(t.name)) continue;
  if (t.name === "cover") continue; // a still: assemble.mjs pushes in on media/cover.png
  if (!RECIPES[t.name]) throw new Error(`no recipe for take ${t.name}`);
  await RECIPES[t.name](t);
}
await browser.close();
