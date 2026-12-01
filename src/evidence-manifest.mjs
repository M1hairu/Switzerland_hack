// sha256 of every regular file in a directory, so anyone can see whether it changed.
// The manifest file at the root is skipped: writing it into the directory must not change the list.
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export const MANIFEST_NAME = "MANIFEST.json";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function relativePath(root, abs) {
  return path.relative(root, abs).split(path.sep).join("/");
}

function walk(dir, root, out) {
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    const rel = relativePath(root, abs);
    if (rel === MANIFEST_NAME) continue;
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      walk(abs, root, out);
      continue;
    }
    if (!st.isFile()) continue;
    out.push({ path: rel, sha256: sha256(readFileSync(abs)) });
  }
}

/** Sorted `{ path, sha256 }` for every regular file under `dir`. Skips `MANIFEST.json`. */
export function manifest(dir) {
  const out = [];
  walk(dir, dir, out);
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}

/**
 * Re-hash `dir` and compare it to `expected` (what `manifest` returned).
 * Returns the first mismatch in path order, or null when the tree matches.
 * `reason` is "missing", "extra", or "changed".
 */
export function check(dir, expected) {
  const current = manifest(dir);
  const exp = [...expected].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  let i = 0;
  let j = 0;
  while (i < exp.length || j < current.length) {
    const e = exp[i];
    const c = current[j];
    if (e && (!c || e.path < c.path)) return { path: e.path, reason: "missing", expected: e.sha256 };
    if (c && (!e || c.path < e.path)) return { path: c.path, reason: "extra", actual: c.sha256 };
    if (e.sha256 !== c.sha256) return { path: e.path, reason: "changed", expected: e.sha256, actual: c.sha256 };
    i += 1;
    j += 1;
  }
  return null;
}
