// web/atmos.js — the Bergwacht world behind every page (#239): a black canvas, an Alpine ridge drawn
// as a field of silk dots (the rlt deck's silk field, folded into mountains: nature seen by a
// computational system, as in guap_hack), film grain, and the SVG filter the true-glass panels
// refract through (feDisplacementMap per colour channel = chromatic dispersion).
// No dependencies, no animation loop: one static SVG built once.
(() => {
  const NS = "http://www.w3.org/2000/svg";
  const el = (tag, attrs = {}) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    return e;
  };

  // ---- the glass filter: displace the backdrop through a soft noise lens, R, G and B by
  // different amounts, then add them back together: edges split into colour like real glass.
  const defs = el("svg", { width: 0, height: 0, "aria-hidden": "true", style: "position:absolute;width:0;height:0" });
  const f = el("filter", { id: "bw-glass", x: "-5%", y: "-5%", width: "110%", height: "110%", "color-interpolation-filters": "sRGB" });
  f.append(
    el("feTurbulence", { type: "fractalNoise", baseFrequency: "0.006 0.009", numOctaves: 2, seed: 11, result: "noise" }),
    el("feGaussianBlur", { in: "noise", stdDeviation: 3, result: "lens" }),
  );
  const chan = [["R", "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0", 30], ["G", "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0", 24], ["B", "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0", 18]];
  for (const [c, m, scale] of chan) {
    f.append(el("feDisplacementMap", { in: "SourceGraphic", in2: "lens", scale, xChannelSelector: "R", yChannelSelector: "G", result: `d${c}` }));
    f.append(el("feColorMatrix", { in: `d${c}`, type: "matrix", values: m, result: `c${c}` }));
  }
  f.append(el("feBlend", { in: "cR", in2: "cG", mode: "screen", result: "rg" }), el("feBlend", { in: "rg", in2: "cB", mode: "screen" }));
  defs.append(f);

  // ---- the ridge of dots
  const W = 1600, H = 900, STEP = 12;
  const crest = (x) => {
    const u = x / W;
    return 560 - 230 * Math.exp(-((u - 0.78) ** 2) / 0.012) - 150 * Math.exp(-((u - 0.56) ** 2) / 0.008)
      - 110 * Math.exp(-((u - 0.33) ** 2) / 0.01) - 60 * Math.exp(-((u - 0.12) ** 2) / 0.006)
      + 14 * Math.sin(u * 41) + 7 * Math.sin(u * 97 + 1.3);
  };
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "xMidYMax slice", class: "silk" });
  const g = el("g", { fill: "#d7d8e4" });
  for (let x = 6; x < W; x += STEP) {
    const cy = crest(x);
    for (let y = 6; y < H; y += STEP) {
      const d = y - cy; // > 0: rock below the crest
      if (d < -STEP) continue; // sky: no dots
      const wave = Math.sin(x * 0.012 + Math.sin(y * 0.02) * 2.4);
      const light = Math.pow(Math.max(0, (wave + 1) / 2), 3);
      const near = Math.exp(-Math.max(0, d) / 46); // brightest on the crest, fading down the face
      const o = Math.min(0.8, 0.03 + near * (0.36 + light * 0.42));
      const r = 0.5 + near * 1.25 + light * 0.45;
      g.append(el("circle", { cx: x, cy: (y + wave * 4).toFixed(1), r: r.toFixed(2), "fill-opacity": o.toFixed(3) }));
    }
  }
  svg.append(g);

  const world = document.createElement("div");
  world.className = "atmos";
  world.setAttribute("aria-hidden", "true");
  const grain = document.createElement("div");
  grain.className = "grain";
  world.append(svg, grain);
  const mount = () => document.body.prepend(defs, world);
  document.body ? mount() : document.addEventListener("DOMContentLoaded", mount);
})();
