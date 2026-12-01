// Build the ≤3-minute demo video from real command output (media/captures/*.txt) and screenshots.
//   node media/build-video.mjs          → media/out/bergwacht-demo.mp4
// Each scene is an HTML page rendered by headless Chromium at 1920×1080, then ffmpeg joins them.

import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, "out");
const FR = path.join(OUT, "frames");
rmSync(FR, { recursive: true, force: true });
mkdirSync(FR, { recursive: true });

const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
function ansi(text) {
  const map = { 1: "b", 2: "d", 31: "r", 32: "g", 33: "y", 36: "c" };
  let out = "", open = 0;
  for (const part of text.split(/(\x1b\[[0-9;]*m)/)) {
    const m = /^\x1b\[([0-9;]*)m$/.exec(part);
    if (!m) { out += esc(part); continue; }
    if (m[1] === "0" || m[1] === "") { out += "</span>".repeat(open); open = 0; continue; }
    for (const code of m[1].split(";")) if (map[code]) { out += `<span class="${map[code]}">`; open++; }
  }
  return out + "</span>".repeat(open);
}
const cap = (name, { from = 0, max = 18 } = {}) => {
  const f = path.join(HERE, "captures", `${name}.txt`);
  if (!existsSync(f)) return null;
  const lines = readFileSync(f, "utf8").replace(/https:\/\/explore\.qore\.network\/qorechain-diana\/tx\//g, "tx ").split("\n").filter(Boolean);
  return ansi(lines.slice(from, from + max).join("\n"));
};

const CSS = `
html,body{margin:0;width:1920px;height:1080px;overflow:hidden;background:#121212;color:#f2f2f2;font-family:"Inter","Helvetica Neue",Helvetica,Arial,sans-serif}
.top{position:absolute;left:90px;right:90px;top:64px;display:flex;align-items:center;gap:22px}
.mark{width:54px;height:54px}
.kicker{font:700 22px/1 "JetBrains Mono",monospace;letter-spacing:2px;color:#d52b1e;text-transform:uppercase}
h1{position:absolute;left:90px;right:90px;top:150px;margin:0;font-size:64px;letter-spacing:-1.5px;line-height:1.08}
.sub{position:absolute;left:90px;right:90px;top:240px;font-size:32px;color:#bdbdbd;line-height:1.35}
.term{position:absolute;left:90px;right:90px;top:340px;bottom:90px;background:#0b0b0b;border:1px solid #2b2b2b;border-radius:10px;padding:30px 34px;
  font:500 23px/1.5 "JetBrains Mono",monospace;white-space:pre-wrap;overflow:hidden;color:#e6e6e6}
.term .b{font-weight:800;color:#fff}.term .d{color:#7d7d7d}.term .r{color:#ff6b5e}.term .g{color:#4fd18b}.term .y{color:#f2c14e}.term .c{color:#5ccfe6}
.img{position:absolute;left:90px;right:90px;top:330px;bottom:70px;display:flex;justify-content:center}
.img img{max-width:100%;max-height:100%;border:1px solid #2b2b2b;border-radius:8px}
.grid{position:absolute;left:90px;right:90px;top:330px;display:grid;grid-template-columns:1fr 1fr;gap:28px}
.card{background:#1b1b1b;border-left:8px solid #d52b1e;padding:26px 30px;font-size:30px;line-height:1.35}
.card b{display:block;font-size:34px;margin-bottom:8px}
.foot{position:absolute;left:90px;bottom:36px;font:600 20px/1 "JetBrains Mono",monospace;color:#666}
`;
const MARK = `<svg class="mark" viewBox="0 0 120 120"><rect width="120" height="120" fill="#d52b1e"/><path d="M14 96 L48 38 L62 60 L74 44 L106 96 Z" fill="#fff"/></svg>`;
const page = (kicker, title, sub, body) => `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head><body>
<div class="top">${MARK}<div class="kicker">${kicker}</div></div><h1>${title}</h1>${sub ? `<div class="sub">${sub}</div>` : ""}${body}
<div class="foot">Bergwacht · QoreChain testnet qorechain-diana · real output, not a mock-up</div></body></html>`;
const term = (html) => (html ? `<div class="term">${html}</div>` : `<div class="term d">(capture missing)</div>`);

const scenes = [];
const add = (secs, html) => scenes.push({ secs, html });
const addImg = (secs, file) => scenes.push({ secs, file });

addImg(6, path.join(HERE, "cover.png"));
add(9, page("The problem", "Payments on a public chain leak everything", "Invoices, bank details and counterparties cannot go on chain in clear. Anything encrypted with classical key exchange today can be harvested now and decrypted after Q-Day. Making the whole rollup private breaks what keeps it honest: anyone must be able to re-execute it.", `<div class="grid">
<div class="card"><b>Public: the L2 transfer</b>amount, accounts, nonce · signed ML-DSA-44 · anyone re-executes and proves fraud</div>
<div class="card"><b>Private: the sealed instruction</b>invoice, memo, IBAN · ML-KEM-1024 to payer, payee, auditor · keys from QoreChain's registry</div>
<div class="card"><b>One hybrid-signed QoreChain tx</b>both posts land atomically from the same wallet; the batch's data hash commits to the sealed one</div>
<div class="card"><b>Bound, not just adjacent</b>wallet ↔ L2 link (ML-DSA-44), same poster, SHA-256, executed-only: replays and front-runs never bind</div></div>`));
add(10, page("Live · public view", "What anyone reading QoreChain sees", "Our posts in the inbox of a live based rollup: links, deposits, sealed instructions (ciphertext only) and the public transfers.", term(cap("01-peek", { max: 12 }))));
add(13, page("Live · auditor view", "What the auditor sees: every payment, reconciled", "The auditor opens each instruction with its ML-KEM-1024 key and checks it against the L2 transaction: same hash, same wallet, same amount and payee.", term(cap("02-audit", { max: 8 }))));
add(14, page("Killer feature · disclosure ticket", "Open ONE payment for a regulator", "The ticket carries only that envelope's content key. Anyone checks it against the post on chain: the key matches the on-chain commitment, it decrypts, it binds to the payment. Every other payment stays sealed; no ML-KEM key is handed over.", term([cap("03-disclose", { max: 4 }), cap("04-check", { max: 12 })].filter(Boolean).join("\n"))));
add(12, page("Killer feature · Q-Day drill", "A stolen classical key moves nothing", "Mallory holds Ana's secp256k1 private key. QoreChain refuses every classical-only transaction from an account with a registered ML-DSA-87 key — not even a fee is taken.", term(cap("05-qday", { max: 10 }))));
add(12, page("Killer feature · crypto-agility drill", "Rotate the auditor's quantum-safe key live", "New instructions follow the on-chain registry; old ones still open with the archived key; the watchtower flags any payment sealed to the retired key after the rotation.", term([cap("06-rotate", { max: 3 }), cap("07-pay-stale", { max: 3 }), cap("09-audit-after", { max: 5 })].filter(Boolean).join("\n"))));
if (existsSync(path.join(HERE, "captures", "10-watch.txt"))) add(16, page("Watchtower · live fraud", "A wrong state root lives one block", "Three times we flipped one bit of a batch root. Three different testnet watchtowers proved it wrong within 1–2 blocks and the chain slashed our bond; ours reached the same verdict from the inbox.", term([cap("22-cheat", { max: 2 }), cap("10-watch", { max: 9 })].filter(Boolean).join("\n"))));
if (existsSync(path.join(HERE, "captures", "17-escape.txt"))) add(13, page("Escape hatch · liveness", "The operator stops: the watchtower batches", "Submitter bonds are per account, so when posts wait too long the watchtower bonds and submits the batch its own replay computed. Every sync also checks that the escrow covers all L2 balances and unpaid exits.", term([cap("17-escape", { from: 4, max: 4 }), cap("27-status", { from: 13, max: 1 })].filter(Boolean).join("\n"))));
if (existsSync(path.join(HERE, "captures", "25-pay-rf.txt"))) add(12, page("Compliance · Travel Rule", "Bank-grade payment data, sealed post-quantum", "An ISO 11649 RF creditor reference (checked before anything is sent) and FATF Travel Rule data in IVMS101 shape ride inside the ML-KEM-1024 envelope. The auditor exports an ISO 20022 camt.054 notification.", term([cap("25-pay-rf", { max: 3 }), cap("26-audit-rf", { max: 3 })].filter(Boolean).join("\n"))));
if (existsSync(path.join(HERE, "captures", "11-board.txt"))) add(9, page("Network board", "Our watchtower re-executes the whole testnet", "Every based qledger-v1 rollup, batch by batch, from data on chain.", term(cap("11-board", { max: 18 }))));
if (existsSync(path.join(HERE, "captures", "12-fastexit.txt"))) add(11, page("Fast exit", "Leave the rollup without waiting an hour", "The user withdraws to a liquidity provider with a sealed 'pay me here'. The LP checks its own replay, pays at once and signs an ML-DSA-87 receipt; it collects after the window.", term(cap("12-fastexit", { max: 10 }))));
if (existsSync(path.join(HERE, "captures", "13-settle.txt"))) add(14, page("EVM settlement check", "Any smart contract can trust the rollup", "BergwachtSettlement reads the operator's ML-DSA-87 key with pqcKeyStatus and checks the batch anchor with pqcVerify; then it verifies an L2 balance with a SHA-256 state witness.", term([cap("13-settle", { max: 6 }), cap("14-prove", { max: 5 })].filter(Boolean).join("\n"))));
if (existsSync(path.join(HERE, "captures", "15-withdraw.txt"))) add(11, page("Settlement", "Withdraw with a Merkle proof; prove the batch anywhere", "Each user withdraws from their own wallet; a second try is refused. Settlement receipts verify against the chain; change one hex digit and they don't.", term([cap("15-withdraw", { max: 6 }), cap("16-receipt", { max: 10 })].filter(Boolean).join("\n"))));
add(8, page("Bergwacht", "Public settlement. Sealed instructions. Always watched.", "ML-DSA-87 · ML-DSA-44 · ML-KEM-1024 · pqcVerify · RDK · 19-item threat model · CBOM · every hash in evidence/", `<div class="grid">
<div class="card"><b>Sealed instructions</b>auditable, never public</div><div class="card"><b>One-payment disclosure</b>for regulators, verified on chain</div>
<div class="card"><b>Watchtower + escape hatch</b>re-executes, proves fraud, batches if the operator stops</div><div class="card"><b>Travel Rule · RF · camt.054</b>bank-grade data, sealed post-quantum</div></div>`));

let total = 0;
const list = [];
scenes.forEach((s, i) => {
  const png = path.join(FR, `${String(i).padStart(2, "0")}.png`);
  if (s.file) execFileSync("cp", [s.file, png]);
  else {
    const html = path.join(FR, `${String(i).padStart(2, "0")}.html`);
    writeFileSync(html, s.html);
    execFileSync("chromium", ["--headless=new", "--disable-gpu", "--no-sandbox", "--hide-scrollbars", "--window-size=1920,1080", `--screenshot=${png}`, `file://${html}`], { stdio: "ignore" });
  }
  const clip = path.join(FR, `${String(i).padStart(2, "0")}.mp4`);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-loop", "1", "-t", String(s.secs), "-i", png, "-vf", `fade=t=in:st=0:d=0.4,fade=t=out:st=${s.secs - 0.4}:d=0.4,format=yuv420p`, "-r", "30", "-c:v", "libx264", "-preset", "medium", "-crf", "20", clip]);
  list.push(`file '${clip}'`);
  total += s.secs;
});
writeFileSync(path.join(FR, "list.txt"), list.join("\n"));
const out = path.join(OUT, "bergwacht-demo.mp4");
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", path.join(FR, "list.txt"), "-c", "copy", "-movflags", "+faststart", out]);
console.log(`${out}: ${scenes.length} scenes, ${total} s`);
if (total > 180) console.log("WARNING: longer than 3 minutes");
