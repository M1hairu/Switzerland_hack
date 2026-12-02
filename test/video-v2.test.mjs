// #231: demo video v2 — readable type in the burned-in captions, cards and cover (no italic serif,
// as on the site, #226), no empty concession shot 05b, the "Stolen key" kicker instead of a name that
// collides with the organisers' Q-Day Drill, and an optional narration track (VOICE=<file>).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseShots } from "../media/video/shots.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");

test("#231 captions, cards and the cover: reading text in --text (Source Serif 4), nothing italic", () => {
  for (const p of ["media/video/caption.html", "media/video/card.html", "media/cover.html"]) {
    const s = read(p);
    assert.doesNotMatch(s, /italic/, `${p}: no italic`);
    assert.match(s, /var\(--text\)/, `${p}: uses --text (Source Serif 4, #239)`);
    assert.doesNotMatch(s, /var\(--sans\)|Inter/, `${p}: no Inter`);
  }
});

test("#231 shot list v2: no 05b, stolen-key kicker, still within 180 s, voiceover script present", () => {
  const shots = parseShots(read("media/video/SHOTS.md"));
  assert.ok(!shots.some((s) => s.id === "05b"));
  for (const id of ["08a", "08b"]) assert.match(shots.find((s) => s.id === id).kicker, /Stolen key/);
  const total = shots.reduce((a, s) => a + s.seconds, 0);
  assert.ok(total <= 180, `${total} s`);
  assert.ok(existsSync(path.join(ROOT, "media/video/VOICEOVER.md")));
});

test("#231 assemble.mjs lays VOICE under the picture, cut to the picture's length", () => {
  const s = read("media/video/assemble.mjs");
  assert.match(s, /process\.env\.VOICE/);
  assert.match(s, /apad,atrim=0:\$\{total\}/);
});
