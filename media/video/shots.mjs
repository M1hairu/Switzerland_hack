// The shot list of the demo video lives in media/video/SHOTS.md (one table, one row per shot).
// The recorder, the assembler and test/demo-video.test.mjs all read it through these two functions,
// so the draft and the owner's re-recording share one list.

const cells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
const isRule = (line) => /^\|?\s*:?-{3,}/.test(line.trim());

/** Rows of the first Markdown table that has an `s` (seconds) and a `caption` column. */
export function parseShots(md) {
  const lines = md.split("\n");
  for (let i = 0; i < lines.length - 1; i++) {
    if (!lines[i].trim().startsWith("|") || !isRule(lines[i + 1])) continue;
    const head = cells(lines[i]).map((h) => h.toLowerCase());
    if (!head.includes("s") || !head.includes("caption")) continue;
    const rows = [];
    for (let j = i + 2; j < lines.length && lines[j].trim().startsWith("|"); j++) {
      const c = cells(lines[j]);
      const row = Object.fromEntries(head.map((h, k) => [h, c[k] ?? ""]));
      rows.push({
        ...row,
        id: row.id ?? row.shot ?? String(rows.length + 1),
        seconds: Number(row.s),
        caption: row.caption === "—" ? "" : row.caption,
      });
    }
    return rows;
  }
  return [];
}

const PATH = /^(media|evidence|web|src|bin|contracts)\/[\w./-]+\.\w+$/;

/** Repository paths named in backticks inside the shot table (commands' file arguments included). */
export function namedFiles(md) {
  const out = [];
  for (const line of md.split("\n")) {
    if (!line.trim().startsWith("|")) continue;
    for (const [, code] of line.matchAll(/`([^`]+)`/g))
      for (const tok of code.split(/\s+/)) {
        const t = tok.replace(/^["'(]+|["'),;:]+$/g, "");
        if (PATH.test(t) && !out.includes(t)) out.push(t);
      }
  }
  return out;
}
