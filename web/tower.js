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
    const TILT = 0.26, MONO = "11px 'JetBrains Mono', ui-monospace, monospace", TINY = "8px 'JetBrains Mono', ui-monospace, monospace";
    let rings = [], W = 0, H = 520, dpr = 1, raf = 0, t0 = performance.now();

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
      // spine
      ctx.strokeStyle = "#ffffff66"; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(cx, y(n - 1) - 26); ctx.lineTo(cx, base + 22); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx - 6, base + 22); ctx.lineTo(cx + 6, base + 22); ctx.stroke();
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
        anchors[g.index] = { x: cx, y: cy, r };
      });
      // callouts
      const rej = [...list].reverse().find((g) => g.rejected), nw = list[n - 1], gen = list[0];
      const boxes = [];
      if (nw) boxes.push({ g: nw, side: 1, lines: [`batch ${nw.index} · newest`, nw.height != null ? `height #${nw.height}` : "", `root ${nw.short}`], col: "#6fb8ff" });
      if (rej) boxes.push({ g: rej, side: -1, lines: [`batch ${rej.index} · drill`, "wrong root rejected", `root ${rej.short}`], col: "#ff7ac8" });
      if (gen && gen !== nw) boxes.push({ g: gen, side: 1, lines: [`batch ${gen.index} · genesis`, gen.count ? `inbox ${gen.labels[0]}…${gen.labels[gen.labels.length - 1]}` : "", `root ${gen.short}`], col: "#ffffffaa" });
      ctx.font = MONO; ctx.lineWidth = 1;
      for (const b of boxes) {
        const lines = b.lines.filter(Boolean), w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 20, h = lines.length * 16 + 12;
        const a = anchors[b.g.index], ax = a.x + b.side * a.r, bx = b.side > 0 ? W - w - 12 : 12, by = Math.min(Math.max(a.y - h / 2 + (b.g.newest ? 18 : 0), 6), H - h - 6);
        const ex = b.side > 0 ? bx : bx + w, ey = by + h / 2;
        ctx.strokeStyle = "#ffffff55"; ctx.beginPath(); ctx.moveTo(ex, ey); ctx.lineTo(ex - b.side * 24, ey); ctx.lineTo(ax, a.y); ctx.stroke();
        ctx.fillStyle = b.col; ctx.beginPath(); ctx.arc(ax, a.y, 2.5, 0, 7); ctx.fill();
        ctx.fillStyle = "#000"; ctx.fillRect(bx, by, w, h); ctx.strokeStyle = "#ffffff33"; ctx.strokeRect(bx + .5, by + .5, w, h);
        lines.forEach((l, k) => { ctx.fillStyle = k === 0 ? b.col : "#ffffffbb"; ctx.fillText(l, bx + 10, by + 18 + k * 16); });
      }
      ctx.fillStyle = "#ffffff77"; ctx.font = MONO; ctx.textAlign = "center";
      ctx.fillText(`bergwacht-1 · ${rings.length} batches · ${rings.reduce((s, g) => s + g.count, 0)} inbox entries`, cx, H - 8); ctx.textAlign = "left";
      if (!still && !document.hidden) raf = requestAnimationFrame(frame);
    }
    const go = () => { if (!raf) raf = requestAnimationFrame(frame); };
    document.addEventListener("visibilitychange", () => { if (document.hidden) { cancelAnimationFrame(raf); raf = 0; } else go(); });
    addEventListener("resize", () => { size(); go(); });
    let last = "";
    const tick = async () => {
      try { const o = await (await fetch("/api/overview")).json(); if (o.error) return; const r = toRings(o.batches), k = JSON.stringify(r); if (k !== last) { last = k; rings = r; go(); } } catch {}
    };
    size(); tick(); setInterval(tick, 4000);
  }
}
