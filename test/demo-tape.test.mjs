// #178: the video storyboard (docs/VIDEO.md) and the tape that plays it (scripts/demo-tape.sh) are one
// shot list. Every shot has a duration, a command or URL and a caption backed by evidence; the total
// fits 3 minutes; the tape runs read-only commands only, with an empty temp key directory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const TAPE = path.join(ROOT, "scripts/demo-tape.sh");
const VIDEO = path.join(ROOT, "docs/VIDEO.md");

// Every CLI subcommand is either read-only (allowed on the tape) or sends / writes something.
const READ_ONLY = ["peek", "status", "history", "check-ticket", "verify", "check-settlement", "rf", "rollups"];
const WRITES = [
  "init", "balances", "fund", "keys", "create", "deposit", "pay", "fastexit", "lp", "exit", "batch", "withdraw",
  "receipt", "audit", "watch", "board", "cheat", "disclose", "rotate", "evm-setup", "deploy", "settle", "prove",
  "qday", "use", "link", "evidence", "demo",
];
// Named in #178; "challenge", "attest" and "bond" are not subcommands (watch challenges, settle attests, create bonds).
const ISSUE_WRITES = ["pay", "deposit", "batch", "settle", "deploy", "link", "init", "rotate", "withdraw", "exit",
  "cheat", "qday", "lp", "fastexit", "disclose"];

// The tape runs only these command lines, byte for byte (#178 rework). A new shot command is a change
// to this reviewed list too; --check refuses any tape line that is not in the script's own copy.
const REVIEWED = String.raw`
head -2 media/captures/25-pay-rf.txt
node bin/bergwacht.mjs peek | grep -E '# (23|24) '
grep -E 'auditor|# 23|sealed payments' media/captures/26-audit-rf.txt
jq '{batchIndex, honestRoot, lieRoot, messages}' evidence/atomic-drill-bergwacht-1-batch8.json
curl -s https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/4BEAC716B8C3DAF3C589EBBC52A4D582670DCC1B7655C89391706ADDE717E7DE | jq '{code: .tx_response.code, height: .tx_response.height, messages: [.tx.body.messages[]["@type"]], fraud_upheld: [.tx_response.events[] | select(.type == "rdk_fraud_upheld") | .attributes | from_entries]}'
node scripts/judge.mjs
node bin/bergwacht.mjs check-ticket evidence/ticket-bergwacht-1-23.json
sed -n 2,7p media/captures/05-qday.txt
curl -s https://api-testnet.qore.host/qorechain/pqc/v1/account/qor16tgtpfmgkdnwjpjzfg80wvd55l7s7m6yq9953q | jq '.account | {address, algorithm_name, key_type, possession_proven}'
jq '{outcome, victimBalance}' evidence/cosigner-probe.json
sed -n 4,6p media/captures/28-escape-live.txt
grep -E 'watch(er|tower) submits batch' evidence/ONCHAIN.md | cut -d'|' -f3
node bin/bergwacht.mjs status
`.trim().split("\n");

const BASH = spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf8" }).stdout.trim();
const bash = (args, opts = {}) => spawnSync(BASH, args, { encoding: "utf8", cwd: ROOT, ...opts });

function helpSubcommands() {
  const r = spawnSync(process.execPath, ["bin/bergwacht.mjs", "help"], {
    encoding: "utf8", cwd: ROOT, env: { ...process.env, BERGWACHT_DIR: mkdtempSync(path.join(tmpdir(), "bw-help-")) },
  });
  const subs = new Set();
  for (const line of r.stdout.split("\n")) {
    const m = line.match(/^ {2,4}([a-z][a-z0-9-]*)(?: {2,}\S| [<[-])/);
    if (m) subs.add(m[1]);
  }
  return subs;
}

/** docs/VIDEO.md → [{ n, title, seconds, caption, evidence, commands[], urls[] }] */
function parseVideo(md) {
  const shots = [];
  let cur = null;
  let fence = false;
  for (const line of md.split("\n")) {
    if (line.startsWith("```")) { fence = cur ? !fence : false; continue; }
    if (fence) { if (line.trim()) cur.commands.push(line.trim()); continue; }
    const h = line.match(/^## (\d+) · (.+) · (\d+) s$/);
    if (h) { cur = { n: Number(h[1]), title: h[2], seconds: Number(h[3]), caption: "", evidence: "", commands: [], urls: [] }; shots.push(cur); continue; }
    if (line.startsWith("## ")) { cur = null; continue; }
    if (!cur) continue;
    let m;
    if ((m = line.match(/^Caption: (.+)$/))) cur.caption = m[1].trim();
    else if ((m = line.match(/^Evidence: (.+)$/))) cur.evidence = m[1].trim();
    else if ((m = line.match(/^URL: (\S+)$/))) cur.urls.push(m[1]);
  }
  return shots;
}

/** `demo-tape.sh --list` → same shape (no title / evidence). */
function parseList(out) {
  const shots = [];
  for (const line of out.split("\n")) {
    let m;
    if ((m = line.match(/^shot (\d+)\t(\d+) s\t(.+)$/))) shots.push({ n: Number(m[1]), seconds: Number(m[2]), caption: m[3], commands: [], urls: [] });
    else if ((m = line.match(/^\$ (.+)$/))) shots.at(-1).commands.push(m[1]);
    else if ((m = line.match(/^open (\S+)$/))) shots.at(-1).urls.push(m[1]);
  }
  return shots;
}

test("help: every subcommand is classified read-only or write; the issue's write list is all write", () => {
  const subs = helpSubcommands();
  assert.ok(subs.size >= 30, `parsed only ${subs.size} subcommands`);
  for (const s of subs) assert.ok(READ_ONLY.includes(s) !== WRITES.includes(s), `unclassified or both: ${s}`);
  for (const s of [...READ_ONLY, ...WRITES]) assert.ok(subs.has(s), `not a subcommand any more: ${s}`);
  for (const s of ISSUE_WRITES) assert.ok(WRITES.includes(s), s);
});

test("demo-tape.sh: bash -n passes, --check passes, it uses a temp BERGWACHT_DIR", () => {
  assert.ok(existsSync(TAPE), "scripts/demo-tape.sh missing");
  const syntax = bash(["-n", TAPE]);
  assert.equal(syntax.status, 0, syntax.stderr);
  const check = bash([TAPE, "--check"]);
  assert.equal(check.status, 0, check.stdout + check.stderr);
  const src = readFileSync(TAPE, "utf8");
  assert.match(src, /BERGWACHT_DIR=\$\(mktemp -d/);
  assert.doesNotMatch(src, /\$HOME|\$\{HOME|~\//, "the tape never points at the owner's key directory");
});

test("demo-tape.sh: every bergwacht subcommand on the tape is read-only, and no command writes", () => {
  const list = bash([TAPE, "--list"]);
  assert.equal(list.status, 0, list.stderr);
  const commands = parseList(list.stdout).flatMap((s) => s.commands);
  assert.ok(commands.length >= 8, `only ${commands.length} commands`);
  for (const c of commands) {
    for (const m of c.matchAll(/bergwacht(?:\.mjs)?\s+([a-z][a-z0-9-]*)/g)) {
      assert.ok(READ_ONLY.includes(m[1]), `write subcommand on the tape: ${c}`);
    }
    assert.doesNotMatch(c, /--send|--grant|scripts\/(atomic-drill|cosigner-probe|demo-fraud)|npm|BERGWACHT_DIR=|sed -i|[;>`]|&&|\$\(/, c);
    if (/^curl /.test(c)) assert.doesNotMatch(c, /\s-(X|d|F|T|o|O)\b|--(data|request|form|upload|output)/, c);
  }
});

test("demo-tape.sh --check refuses a tape with a write command injected", () => {
  const src = readFileSync(TAPE, "utf8");
  const injected = [
    ...ISSUE_WRITES.map((s) => `node bin/bergwacht.mjs ${s} ana ben 1`),
    "node bin/bergwacht.mjs watch --once",
    "node bin/bergwacht.mjs board",
    "node bin/bergwacht.mjs audit",
    "npx bergwacht pay ana ben 1",
    "node scripts/atomic-drill.mjs --send",
    "node scripts/cosigner-probe.mjs",
    "npm run demo:fraud",
    "BERGWACHT_DIR=/home/x node bin/bergwacht.mjs status",
    "curl -s -X POST https://api-testnet.qore.host/cosmos/tx/v1beta1/txs",
    "curl -s -d @tx.json https://api-testnet.qore.host/cosmos/tx/v1beta1/txs",
    "node bin/bergwacht.mjs status > evidence/x.txt",
    "node bin/bergwacht.mjs status; node bin/bergwacht.mjs pay ana ben 1",
    "sed -i s/a/b/ README.md",
    "rm -rf evidence",
    // the reviewer's bypasses of the earlier word-after-bergwacht.mjs parser (#223)
    "node bin/bergwacht.mjs -x pay ana ben 1",
    "node bin/bergwacht.mjs --rpc x pay ana ben 1",
    "sed -n 'w /tmp/bw-x' media/captures/05-qday.txt",
    "sed -n '1e touch /tmp/bw-x' media/captures/05-qday.txt",
    "sed --in-place s/a/b/ README.md",
    "sed -f evil.sed README.md",
    "cat ~/.config/berg*/*",
    "grep -r . ~/.config/berg?acht",
    "head -c 5 $HOME/.ssh/id_rsa",
    "curl --json '{}' https://api-testnet.qore.host/cosmos/tx/v1beta1/txs",
    "curl file:///etc/passwd",
    "node bin/bergwacht.mjs status | tee evidence/x.txt",
    // one byte off an allowed line is not allowed either
    "node bin/bergwacht.mjs status ",
    "node  bin/bergwacht.mjs status",
  ];
  const dir = mkdtempSync(path.join(tmpdir(), "bw-tape-"));
  mkdirSync(path.join(dir, "scripts"));
  const copy = path.join(dir, "scripts/demo-tape.sh");
  for (const cmd of injected) {
    const at = src.indexOf("\n$ ");
    assert.ok(at > 0, "no '$ ' command line in the tape");
    writeFileSync(copy, src.slice(0, at) + `\n$ ${cmd}` + src.slice(at));
    const r = bash([copy, "--check"], { cwd: dir });
    assert.notEqual(r.status, 0, `--check passed with: ${cmd}`);
  }
});

test("docs/VIDEO.md: ≤ 180 s, every shot has a duration, a command or URL, a caption and its evidence", () => {
  const md = readFileSync(VIDEO, "utf8");
  const shots = parseVideo(md);
  assert.ok(shots.length >= 8, `only ${shots.length} shots`);
  shots.forEach((s, i) => assert.equal(s.n, i + 1, "shots numbered 1, 2, 3, …"));
  const total = shots.reduce((t, s) => t + s.seconds, 0);
  assert.ok(total > 0 && total <= 180, `total ${total} s`);
  assert.match(md, new RegExp(`^Total: ${total} s`, "m"), "the Total line matches the sum");
  for (const s of shots) {
    assert.ok(s.seconds > 0, `${s.n}: duration`);
    assert.ok(s.commands.length + s.urls.length > 0, `${s.n}: no command or URL`);
    assert.ok(s.caption, `${s.n}: no caption`);
    const words = s.caption.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
    assert.ok(words.length <= 16, `${s.n}: caption ${words.length} words`);
    assert.ok(s.evidence, `${s.n}: no evidence line`);
    const files = [...s.evidence.matchAll(/`((?:evidence|media\/captures)\/[^`\s]+)`/g)].map((m) => m[1]);
    assert.ok(files.length || /output of /.test(s.evidence), `${s.n}: evidence names no evidence/ file or command output`);
    for (const f of files) assert.ok(existsSync(path.join(ROOT, f)), `${s.n}: missing ${f}`);
    for (const f of s.commands.flatMap((c) => [...c.matchAll(/\b((?:evidence|media\/captures)\/[\w.-]+)/g)].map((m) => m[1]))) {
      assert.ok(existsSync(path.join(ROOT, f)), `${s.n}: command reads missing ${f}`);
    }
  }
});

test("docs/VIDEO.md and demo-tape.sh --list are the same shot list", () => {
  const video = parseVideo(readFileSync(VIDEO, "utf8")).map(({ n, seconds, caption, commands, urls }) => ({ n, seconds, caption, commands, urls }));
  const tape = parseList(bash([TAPE, "--list"]).stdout);
  assert.deepEqual(tape, video);
});

test("demo-tape.sh: the allowed command lines are exactly the reviewed list, and the tape runs all of them", () => {
  const allowed = bash([TAPE, "--allowed"]);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.deepEqual(allowed.stdout.replace(/\n$/, "").split("\n"), REVIEWED);
  assert.deepEqual(parseList(bash([TAPE, "--list"]).stdout).flatMap((x) => x.commands), REVIEWED);
  const src = readFileSync(TAPE, "utf8");
  assert.doesNotMatch(src, /READ_ONLY|PROGRAMS|refuse\(\)/, "no command parser left: exact-match allowlist only");
});

test("docs/VIDEO.md: the batch-8 shots say on screen that it is a drill; shot 10 is the escape-hatch run", () => {
  const shots = parseVideo(readFileSync(VIDEO, "utf8"));
  for (const n of [4, 5, 6, 11]) assert.match(shots[n - 1].caption, /drill/i, `shot ${n}: ${shots[n - 1].caption}`);
  assert.match(shots[9].caption, /escape-hatch run/i, shots[9].caption);
  assert.doesNotMatch(shots[9].caption, /went dark/i, shots[9].caption);
});

test("demo-tape.sh --dry-run prints the shots and runs nothing", () => {
  const r = bash([TAPE, "--dry-run"], { env: { ...process.env, PATH: "/nonexistent" } });
  // no node / curl on PATH: a dry run that tried to execute a command would fail
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /node bin\/bergwacht\.mjs check-ticket/);
});
