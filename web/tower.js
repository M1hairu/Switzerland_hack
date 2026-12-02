// #315: "the watch tower" — one ring per settlement batch on a vertical spine. Read-only view of /api/overview.
const MAX_DOTS = 24;
export function toRings(batches) {
  const word = (s) => { s = String(s).toUpperCase(); return s.includes("FINAL") ? "final" : s.includes("REJECT") || s.includes("CHALLENG") ? "rejected" : "pending"; };
  const sorted = (batches ?? []).slice().sort((a, b) => a.index - b.index);
  const counts = sorted.map((b) => (b.inboxStart != null && b.inboxEnd != null ? Math.max(0, b.inboxEnd - b.inboxStart + 1) : 0));
  const max = Math.max(0, ...counts);
  return sorted.map((b, i) => {
    const count = counts[i], status = word(b.status), r = b.root ?? "";
    const all = Array.from({ length: Math.min(count, MAX_DOTS) }, (_, k) => b.inboxStart + (count <= MAX_DOTS ? k : Math.round((k * (count - 1)) / (MAX_DOTS - 1))));
    return {
      index: b.index, status, count, labels: all,
      radius: max ? 0.35 + 0.65 * (count / max) : 0.35,
      rejected: status === "rejected", final: status === "final", newest: i === sorted.length - 1,
      root: r, short: r.length > 11 ? `${r.slice(0, 6)}…${r.slice(-4)}` : r, height: b.submittedAt,
    };
  });
}

if (typeof document !== "undefined") {
  const host = document.getElementById("tower");
  if (host) {
    const cv = document.createElement("canvas"); cv.setAttribute("role", "img");
    cv.setAttribute("aria-label", "Settlement batches drawn as rings on a vertical spine, newest on top");
    host.appendChild(cv);
    const ctx = cv.getContext("2d"), still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const BIG = "500 56px 'EB Garamond', 'Cormorant Garamond', Georgia, serif", TILT = 0.26, MONO = "11px 'JetBrains Mono', ui-monospace, monospace", TINY = "8px 'JetBrains Mono', ui-monospace, monospace";
    let facts = {}, rings = [], W = 0, H = 590, dpr = 1, raf = 0, t0 = performance.now();

    const size = () => {
      dpr = Math.min(devicePixelRatio || 1, 1.5); W = host.clientWidth || 900;
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.width = W + "px"; cv.style.height = H + "px";
    };
    const shown = () => (rings.length > 30 ? [rings[0], ...rings.slice(-29)] : rings);

    function frame(now) {
      raf = 0;
      const rot = still ? 0.6 : ((now - t0) / 40000) * Math.PI * 2;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
      const list = shown(), n = list.length, cx = W / 2, base = H - 74, top = 46;
      if (!n) return;
      const step = Math.min(30, (base - top) / Math.max(1, n - 1)), R = Math.min(W * 0.2, 175);
      const y = (i) => base - i * step;
      // measurement grid: perspective floor lines to a vanishing point above the tower, plus faint verticals
      ctx.strokeStyle = "#ffffff0d"; ctx.lineWidth = 1; ctx.beginPath();
      for (let gx = 0; gx <= W; gx += 60) { ctx.moveTo(gx, 0); ctx.lineTo(gx, H); }
      for (let k = -14; k <= 14; k++) { ctx.moveTo(cx + k * 14, top - 10); ctx.lineTo(cx + k * 110, H); }
      for (let k = 0; k < 8; k++) { const gy = base + 22 + Math.pow(k / 7, 1.8) * (H - base - 22); ctx.moveTo(0, gy); ctx.lineTo(W, gy); }
      ctx.stroke();
      // spine
      ctx.strokeStyle = "#ffffff66"; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(cx, y(n - 1) - 26); ctx.lineTo(cx, base + 22); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx - 6, base + 22); ctx.lineTo(cx + 6, base + 22); ctx.stroke();
      ctx.font = TINY; ctx.fillStyle = "#ffffff77"; ctx.strokeStyle = "#ffffff55";
      list.forEach((g, i) => { ctx.beginPath(); ctx.moveTo(cx - 5, y(i)); ctx.lineTo(cx, y(i)); ctx.stroke(); if (g.height != null && (i % 2 === 0 || i === n - 1)) { ctx.textAlign = "right"; ctx.fillText(`#${g.height}`, cx - 9, y(i) + 3); ctx.textAlign = "left"; } });
      // dimension line, right edge
      const dx = W - 14, d0 = y(n - 1) - 26, d1 = base + 22; ctx.strokeStyle = "#ffffff55"; ctx.beginPath();
      ctx.moveTo(dx, d0); ctx.lineTo(dx, d1); ctx.moveTo(dx - 5, d0); ctx.lineTo(dx + 5, d0); ctx.moveTo(dx - 5, d1); ctx.lineTo(dx + 5, d1); ctx.stroke();
      ctx.save(); ctx.translate(dx - 6, (d0 + d1) / 2); ctx.rotate(-Math.PI / 2); ctx.textAlign = "center"; ctx.fillStyle = "#ffffff99"; ctx.font = MONO;
      ctx.fillText(`${rings.length} batches · ${rings.reduce((s, g) => s + g.count, 0)} inbox entries`, 0, 0); ctx.restore(); ctx.textAlign = "left";
      const anchors = {};
      list.forEach((g, i) => {
        const r = g.radius * R, cy = y(i), col = g.rejected ? "#ff7ac8" : g.newest ? "#6fb8ff" : g.final ? "#ffffff55" : "#ffffff99";
        ctx.save();
        if (g.rejected || g.newest) { ctx.shadowColor = col; ctx.shadowBlur = g.rejected ? 14 : 10; }
        ctx.strokeStyle = col; ctx.lineWidth = g.rejected || g.newest ? 1.4 : 0.8;
        ctx.globalAlpha = 0.45; ctx.beginPath(); ctx.ellipse(cx, cy, r, r * TILT, 0, Math.PI, 2 * Math.PI); ctx.stroke();   // back half
        ctx.globalAlpha = 1; ctx.beginPath(); ctx.ellipse(cx, cy, r, r * TILT, 0, 0, Math.PI); ctx.stroke();               // front half
        ctx.restore();
        // dots rotate with the tower
        const m = g.labels.length;
        g.labels.forEach((seq, k) => {
          const a = rot + (k / m) * Math.PI * 2 + i * 0.7, px = cx + Math.cos(a) * r, pz = Math.sin(a), py = cy + pz * r * TILT;
          const tw = still ? 1 : 0.65 + 0.35 * Math.sin(now / 700 + k * 1.9 + i);
          ctx.globalAlpha = (0.35 + 0.65 * (pz + 1) / 2) * tw; ctx.fillStyle = g.rejected ? "#ff7ac8" : g.newest ? "#6fb8ff" : "#fff";
          ctx.beginPath(); ctx.arc(px, py, pz > 0 ? 2 : 1.4, 0, 7); ctx.fill();
          if (m <= 12 && r > 60) { ctx.globalAlpha = (0.25 + 0.5 * (pz + 1) / 2) * tw; ctx.fillStyle = "#ffffff99"; ctx.font = TINY; ctx.fillText(seq, px + 4, py - 3); }
        });
        ctx.globalAlpha = 1;
        anchors[g.index] = anchors[g.index] && g.rejected === false && anchors[g.index].rej ? anchors[g.index] : { x: cx, y: cy, r, rej: !!g.rejected }; g.anchor = { x: cx, y: cy, r };
      });
      // callouts
      const rej = [...list].reverse().find((g) => g.rejected), nw = list[n - 1], gen = list[0];
      const txt = (k) => (facts[k] == null ? "–" : String(facts[k]));
      const kx = facts.all ? "all re-executed" : `${facts.ver ?? 0} of them re-executed by our replay`;
      const boxes = [];
      if (nw) boxes.push({ g: nw, side: 1, big: txt("final"), lines: [`batches final · ${kx}`, `batch ${nw.index} newest${nw.height != null ? ` · #${nw.height}` : ""}`, `root ${nw.short}`], col: "#6fb8ff" });
      if (rej) boxes.push({ g: rej, side: -1, big: txt("rejected"), lines: ["wrong roots caught · rejected on chain", `batch ${rej.index}`, `root ${rej.short}`], col: "#ff7ac8" });
      if (gen && gen !== nw) boxes.push({ g: gen, side: 1, lines: [`batch ${gen.index} · genesis`, gen.count ? `inbox ${gen.labels[0]}…${gen.labels[gen.labels.length - 1]}` : "", `root ${gen.short}`], col: "#ffffffaa" });
      boxes.push({ g: { index: "base" }, base: true, side: -1, big: txt("escrow"), lines: ["QOR escrow on QoreChain", "held by the rollup"], col: "#ffffffcc" });
      anchors.base = { x: cx, y: base + 22, r: 0 };
      ctx.lineWidth = 1;
      for (const b of boxes) {
        ctx.font = MONO;
        const lines = b.lines.filter(Boolean), bigW = b.big ? (ctx.font = BIG, ctx.measureText(b.big).width) : 0; ctx.font = MONO;
        const w = Math.max(bigW, ...lines.map((l) => ctx.measureText(l).width)) + 22, h = lines.length * 16 + 14 + (b.big ? 52 : 0);
        const a = b.g.anchor || anchors[b.g.index], ax = a.x + b.side * a.r, bx = b.side > 0 ? W - w - 34 : 12;
        const by = b.base ? H - h - 14 : Math.min(Math.max(a.y - h / 2 + (b.g.newest ? 18 : 0), 6), H - h - 6);
        const ex = b.side > 0 ? bx : bx + w, ey = by + h / 2;
        ctx.strokeStyle = "#ffffff55"; ctx.beginPath(); ctx.moveTo(ex, ey); ctx.lineTo(ex - b.side * 24, ey); ctx.lineTo(ax, a.y); ctx.stroke();
        ctx.fillStyle = b.col; ctx.beginPath(); ctx.arc(ax, a.y, 2.5, 0, 7); ctx.fill();
        ctx.fillStyle = "#000"; ctx.fillRect(bx, by, w, h); ctx.strokeStyle = "#ffffff33"; ctx.strokeRect(bx + .5, by + .5, w, h);
        let ty = by + 18;
        if (b.big) { ctx.font = BIG; ctx.fillStyle = b.col; ctx.fillText(b.big, bx + 11, by + 50); ctx.font = MONO; ty = by + 70; }
        lines.forEach((l, k) => { ctx.fillStyle = k === 0 ? b.col : "#ffffffbb"; ctx.fillText(l, bx + 11, ty + k * 16); });
      }
      if (!still && !document.hidden) raf = requestAnimationFrame(frame);
    }
    const go = () => { if (!raf) raf = requestAnimationFrame(frame); };
    document.addEventListener("visibilitychange", () => { if (document.hidden) { cancelAnimationFrame(raf); raf = 0; } else go(); });
    addEventListener("resize", () => { size(); go(); });
    let last = "";
    const tick = async () => {
      try { const o = await (await fetch("/api/overview")).json(); if (o.error) return; const fin = o.batches.filter((b) => /FINAL/i.test(b.status)); facts = { final: o.counts?.final, rejected: o.counts?.rejected, escrow: o.rollup?.escrow == null ? null : (Number(o.rollup.escrow) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 }), all: fin.length > 0 && fin.every((b) => b.verified === true), ver: fin.filter((b) => b.verified === true).length };
      const r = toRings(o.batches), k = JSON.stringify([r, facts]); if (k !== last) { last = k; rings = r; go(); } } catch {}
    };
    size(); tick(); setInterval(tick, 4000);
  }
}
