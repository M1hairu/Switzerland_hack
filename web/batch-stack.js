// #315: the settlement batches as a 3D stack of frosted glass cards. Read-only view of /api/overview.
export function toCards(batches) {
  const word = (s) => { s = String(s).toUpperCase(); return s.includes("FINAL") ? "final" : s.includes("REJECT") || s.includes("CHALLENG") ? "rejected" : "pending"; };
  return (batches ?? []).slice()
    .sort((a, b) => (a.submittedAt ?? 0) - (b.submittedAt ?? 0) || a.index - b.index)
    .map((b) => {
      const r = b.root ?? "", status = word(b.status);
      return {
        index: b.index, status, vivid: status === "rejected",
        short: r.length > 11 ? `${r.slice(0, 6)}…${r.slice(-4)}` : r,
        root: r, height: b.submittedAt,
        inbox: b.inboxStart != null ? `${b.inboxStart}→${b.inboxEnd ?? ""}` : "",
        posts: b.posts,
      };
    });
}

if (typeof document !== "undefined") {
  const host = document.getElementById("batch-stack");
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  let last = "";
  const draw = (cards) => {
    const shown = cards.slice(-(innerWidth < 1100 ? 8 : 14)), key = JSON.stringify(shown);
    if (key === last) return; last = key;
    host.innerHTML = `<div class="bs-row">${shown.map((c, i) => `<div class="bs-card ${c.status}${c.vivid ? " vivid" : ""}${i === shown.length - 1 ? " focus" : ""}" tabindex="0" style="--i:${i}" aria-label="Batch ${esc(c.index)}, ${c.status}">
      <div class="bs-n">#${esc(c.index)}<i class="bs-t">${c.status === "final" ? "✓" : c.status === "rejected" ? "✕" : "…"}</i></div><div class="bs-more"><div class="bs-s">${c.status.toUpperCase()}</div><div class="bs-r">${esc(c.short)}</div><div class="bs-i">${c.inbox ? `inbox ${esc(c.inbox)}` : ""}${c.height != null ? `<br>submitted #${esc(c.height)}` : ""}</div></div>
      <div class="bs-tip" role="tooltip">batch ${esc(c.index)} · ${c.posts ?? "?"} posts${c.inbox ? ` · inbox ${esc(c.inbox)}` : ""}${c.height != null ? ` · submitted #${esc(c.height)}` : ""}<br><span class="bs-mono">${esc(c.root)}</span></div></div>`).join("")}</div>`;
  };
  const tick = async () => {
    try { const o = await (await fetch("/api/overview")).json(); if (!o.error) draw(toCards(o.batches)); } catch {}
  };
  if (host) { tick(); setInterval(tick, 4000); addEventListener("resize", () => { last = ""; tick(); }); }
}
