// #154: the demo video's shot list (media/video/SHOTS.md) is the one source the draft is built
// from and the owner re-records from. It must fit the 3-minute limit, keep captions short, and
// every capture / evidence / live-output file it names must exist in the repository.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseShots, namedFiles } from "../media/video/shots.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const md = readFileSync(path.join(ROOT, "media/video/SHOTS.md"), "utf8");
const shots = parseShots(md);

test("SHOTS.md: at least the eleven story beats, total ≤ 180 s", () => {
  assert.ok(shots.length >= 11, `only ${shots.length} shots parsed`);
  const total = shots.reduce((s, x) => s + x.seconds, 0);
  assert.ok(total > 0 && total <= 180, `total ${total} s`);
  for (const s of shots) assert.ok(s.seconds > 0 && Number.isFinite(s.seconds), `${s.id}: ${s.seconds}`);
});

test("SHOTS.md: every caption is at most 12 words", () => {
  for (const s of shots) {
    const words = s.caption.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
    assert.ok(words.length <= 12, `${s.id}: ${words.length} words — ${s.caption}`);
  }
});

test("SHOTS.md: every capture, evidence and live-output file it names exists", () => {
  const files = namedFiles(md);
  assert.ok(files.some((f) => f.startsWith("media/captures/")), "names no capture");
  assert.ok(files.some((f) => f.startsWith("evidence/")), "names no evidence file");
  for (const f of files) assert.ok(existsSync(path.join(ROOT, f)), `missing: ${f}`);
});

test("parseShots / namedFiles read a table and ignore prose", () => {
  const t = [
    "intro media/captures/nope.txt is prose, not a row",
    "| id | s | source | caption |",
    "|---|---|---|---|",
    "| 1 | 6 | `media/cover.png` | Hello there |",
    "| 2a | 7.5 | `media/captures/05-qday.txt` + `evidence/ONCHAIN.md` | Two |",
  ].join("\n");
  const s = parseShots(t);
  assert.deepEqual(s.map((x) => [x.id, x.seconds, x.caption]), [["1", 6, "Hello there"], ["2a", 7.5, "Two"]]);
  assert.deepEqual(namedFiles(t), ["media/cover.png", "media/captures/05-qday.txt", "evidence/ONCHAIN.md"]);
});
