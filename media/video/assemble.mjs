// Cut the shots of media/video/SHOTS.md out of the recorded takes, burn the captions in, and join
// them into media/out/bergwacht-demo-draft.mp4 (1920×1080, 30 fps, H.264, no audio).
//   node media/video/assemble.mjs        (after media/video/record.mjs; needs ffmpeg)
// Rows that share a take are consecutive pieces of one recording: no cut between them, only the
// caption changes. Between takes the picture dips to the night colour for half a second.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseShots } from "./shots.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const WORK = process.env.VIDEO_WORK ?? path.join(ROOT, "media/out/video-work");
const OUT = process.env.VIDEO_OUT ?? path.join(ROOT, "media/out/bergwacht-demo-draft.mp4");
const FPS = 30, NIGHT = "0x05070d", CRF = process.env.CRF ?? "20";
mkdirSync(path.join(WORK, "cut"), { recursive: true });

const shots = parseShots(readFileSync(path.join(HERE, "SHOTS.md"), "utf8"));
const takes = [];
for (const s of shots) {
  let t = takes.at(-1);
  if (!t || t.name !== s.take) takes.push((t = { name: s.take, seconds: 0, shots: [] }));
  t.shots.push({ ...s, at: t.seconds });
  t.seconds += s.seconds;
}

const ff = (args) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "inherit" });
const RGB = "format=gbrp";
const parts = [];

for (const [i, t] of takes.entries()) {
  const dur = t.seconds, frames = Math.round(dur * FPS);
  const args = [];
  let base;
  if (t.name === "cover") {
    // slow push-in on the cover, toward the title; upscaled first so the zoom does not step
    args.push("-loop", "1", "-framerate", String(FPS), "-t", String(dur), "-i", path.join(ROOT, "media/cover.png"));
    base = `[0:v]scale=5760:3240:flags=lanczos,zoompan=z='1+0.075*on/${frames}':x='(iw-iw/zoom)*0.30':y='(ih-ih/zoom)*0.34':d=1:s=1920x1080:fps=${FPS},${RGB}`;
  } else {
    const meta = path.join(WORK, `${t.name}.json`), webm = path.join(WORK, `${t.name}.webm`);
    if (!existsSync(meta) || !existsSync(webm)) {
      if (process.env.ALLOW_MISSING) { console.warn(`  ${t.name}: not recorded, skipped (preview)`); continue; }
      throw new Error(`take ${t.name} not recorded: run media/video/record.mjs ${t.name}`);
    }
    const { start } = JSON.parse(readFileSync(meta, "utf8"));
    args.push("-ss", start.toFixed(3), "-t", String(dur + 1), "-i", webm);
    base = `[0:v]setpts=PTS-STARTPTS,fps=${FPS},scale=1920:1080:flags=lanczos,setsar=1,tpad=stop_mode=clone:stop_duration=2,trim=duration=${dur},${RGB}`;
  }
  const chains = [`${base}[v0]`];
  let last = "v0", k = 1;
  for (const [j, s] of t.shots.entries()) {
    const png = path.join(WORK, `cap-${s.id}.png`);
    if (!s.caption) continue;
    if (!existsSync(png)) throw new Error(`caption ${s.id} not rendered: run media/video/record.mjs captions`);
    args.push("-loop", "1", "-framerate", String(FPS), "-t", String(dur), "-i", png);
    const a = s.at + (j === 0 ? 0.7 : 0.3);
    const b = s.at + s.seconds - (j === t.shots.length - 1 ? 1.0 : 0.5);
    chains.push(`[${k}:v]format=rgba,fade=t=in:st=${a}:d=0.5:alpha=1,fade=t=out:st=${b}:d=0.45:alpha=1[c${k}]`);
    chains.push(`[${last}][c${k}]overlay=0:0:format=gbrp[v${k}]`);
    last = `v${k}`; k++;
  }
  const fin = i === 0 ? 1.0 : 0.45;
  chains.push(`[${last}]fade=t=in:st=0:d=${fin}:color=${NIGHT},fade=t=out:st=${dur - 0.45}:d=0.45:color=${NIGHT},` +
    `scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[out]`);
  const part = path.join(WORK, "cut", `${String(i).padStart(2, "0")}-${t.name}.mp4`);
  ff([...args, "-filter_complex", chains.join(";"), "-map", "[out]", "-frames:v", String(frames), "-r", String(FPS),
    "-c:v", "libx264", "-preset", "slow", "-crf", CRF, "-pix_fmt", "yuv420p", "-g", String(FPS * 2),
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv", part]);
  parts.push(part);
  console.log(`  ${t.name}: ${dur} s (${t.shots.map((s) => s.id).join(", ")})`);
}

const list = path.join(WORK, "cut", "list.txt");
writeFileSync(list, parts.map((p) => `file '${p}'`).join("\n") + "\n");
ff(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", OUT]);
const total = shots.reduce((a, s) => a + s.seconds, 0);
console.log(`→ ${path.relative(ROOT, OUT)} (${total} s)`);
