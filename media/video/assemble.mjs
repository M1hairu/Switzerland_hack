// Cut the shots of media/video/SHOTS.md out of the recorded takes, burn the captions in, and join
// them into media/out/bergwacht-demo.mp4 (1920×1080, 30 fps, H.264; narration when VOICE=<file> is set).
//   node media/video/assemble.mjs        (after media/video/record.mjs; needs ffmpeg)
// Rows that share a take are consecutive pieces of one recording: no cut between them, only the
// caption changes. Between takes: a 4-frame touch of black, no dip (#239).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseShots } from "./shots.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const WORK = process.env.VIDEO_WORK ?? path.join(ROOT, "media/out/video-work");
const OUT = process.env.VIDEO_OUT ?? path.join(ROOT, "media/out/bergwacht-demo.mp4");
const FPS = 30, NIGHT = "0x020203", CRF = process.env.CRF ?? "20";
mkdirSync(path.join(WORK, "cut"), { recursive: true });

const shots = parseShots(readFileSync(path.join(HERE, "SHOTS.md"), "utf8"));
const takes = [];
for (const s of shots) {
  let t = takes.at(-1);
  if (!t || t.name !== s.take) takes.push((t = { name: s.take, seconds: 0, shots: [] }));
  t.shots.push({ ...s, at: t.seconds });
  t.seconds += s.seconds;
}

// #224 camera: piecewise eased value of one key (z, x or y) over the take's keyframes, as an
// ffmpeg expression in `it` (input time, s). Each keyframe moves from the previous target to its own
// over `ms`, cubic in-out; before the first keyframe the frame is full (z 1, centre 960×540).
export function camExpr(cam, key) {
  const start = { z: 1, x: 960, y: 540 };
  const vals = [start[key], ...cam.map((k) => k[key])];
  let e = String(vals.at(-1));
  for (let i = cam.length - 1; i >= 0; i--) {
    const t = cam[i].t, d = Math.max(0.05, cam[i].ms / 1000), a = vals[i], b = vals[i + 1];
    const p = `((it-${t})/${d})`;
    const ease = `if(lt(${p},0.5),4*pow(${p},3),1-pow(-2*${p}+2,3)/2)`;
    e = `if(lt(it,${t}),${a},if(lt(it,${t + d}),${a}+(${b - a})*${ease},${e}))`;
  }
  return e;
}
const camFilter = (cam) => {
  const Z = camExpr(cam, "z"), X = camExpr(cam, "x"), Y = camExpr(cam, "y");
  // upscaled 2× first so the pan does not step a whole pixel at a time
  return `scale=3840:2160:flags=lanczos,zoompan=z='${Z}':x='clip(2*(${X})-iw/zoom/2,0,iw-iw/zoom)':y='clip(2*(${Y})-ih/zoom/2,0,ih-ih/zoom)':d=1:s=1920x1080:fps=${FPS}`;
};

const ff = (args) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "inherit" });
const RGB = "format=gbrp";
const parts = [];
let frameInputs = null;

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
    const { start, cam = [], frame = false } = JSON.parse(readFileSync(meta, "utf8"));
    args.push("-ss", start.toFixed(3), "-t", String(dur + 1), "-i", webm);
    base = `[0:v]setpts=PTS-STARTPTS,fps=${FPS},scale=1920:1080:flags=lanczos,setsar=1,tpad=stop_mode=clone:stop_duration=2,trim=duration=${dur}` +
      (cam.length ? `,${camFilter(cam)}` : "") + `,${RGB}`;
    if (frame) {
      // the page as a window on the brand backdrop (frame.html): 1600×900 at (160, 18), rounded
      const bg = path.join(WORK, "frame-bg.png"), mask = path.join(WORK, "frame-mask.png");
      if (!existsSync(bg) || !existsSync(mask)) throw new Error("frame assets missing: run media/video/record.mjs captions");
      args.push("-loop", "1", "-framerate", String(FPS), "-t", String(dur), "-i", bg);
      args.push("-loop", "1", "-framerate", String(FPS), "-t", String(dur), "-i", mask);
      frameInputs = [args.filter((a) => a === "-i").length - 2, args.filter((a) => a === "-i").length - 1];
    } else frameInputs = null;
  }
  const chains = [];
  let k;
  if (frameInputs) {
    const [bgI, maskI] = frameInputs;
    chains.push(`${base},scale=1600:900:flags=lanczos,format=rgba[pg]`);
    chains.push(`[${maskI}:v]format=rgba,crop=1600:900:160:18,alphaextract[mk]`);
    chains.push(`[pg][mk]alphamerge[win]`);
    chains.push(`[${bgI}:v]format=rgba[bg]`);
    chains.push(`[bg][win]overlay=160:18:format=auto,${RGB}[v0]`);
    k = maskI + 1;
  } else { chains.push(`${base}[v0]`); k = 1; }
  let last = "v0";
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
  // #239: no dips to black between takes (the critic counted ten blinks): a 4-frame touch only;
  // the first take fades in, the last fades out
  const fin = i === 0 ? 1.0 : 0.13, fout = i === takes.length - 1 ? 0.8 : 0.13;
  chains.push(`[${last}]fade=t=in:st=0:d=${fin}:color=${NIGHT},fade=t=out:st=${dur - fout}:d=${fout}:color=${NIGHT},` +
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
const total = shots.reduce((a, s) => a + s.seconds, 0);
// v2 (#231): VOICE=<audio file> lays the owner's narration under the picture (AAC 160k), padded with
// silence or cut to the picture's length. No VOICE → a silent video, as before.
const VOICE = process.env.VOICE;
if (VOICE && !existsSync(VOICE)) throw new Error(`VOICE ${VOICE} not found`);
ff(["-f", "concat", "-safe", "0", "-i", list, ...(VOICE ? ["-i", VOICE] : []), "-c:v", "copy",
  ...(VOICE ? ["-map", "0:v", "-map", "1:a", "-af", `apad,atrim=0:${total}`, "-c:a", "aac", "-b:a", "160k"] : []),
  "-movflags", "+faststart", OUT]);
console.log(`→ ${path.relative(ROOT, OUT)} (${total} s)`);
