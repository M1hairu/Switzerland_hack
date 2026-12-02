// #65: a command a jury copies from a README shell block must be a real CLI subcommand.
// Fenced ```sh / ```bash / ```shell blocks only. A line (or a && / || / ; segment) that starts
// with `bw ` or `node bin/bergwacht.mjs ` contributes the next token, never a flag or argument.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");

/** Subcommands named in fenced shell blocks. Order of first appearance, no duplicates. */
function readmeSubcommands(markdown) {
  const cmds = [];
  const fences = markdown.matchAll(/```(?:sh|bash|shell)[^\n]*\n([\s\S]*?)```/g);
  for (const fence of fences) {
    for (const rawLine of fence[1].split("\n")) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      for (const segment of line.split(/&&|\|\||;/)) {
        const match = segment.trim().match(/^(?:bw|node\s+bin\/bergwacht\.mjs)\s+(\S+)/);
        if (!match || match[1].startsWith("-")) continue;
        cmds.push(match[1]);
      }
    }
  }
  return [...new Set(cmds)];
}

/** Commands from `commands` that are not their own token in the CLI help text. */
function commandsMissingFromHelp(commands, help) {
  const tokens = new Set();
  for (const raw of help.split(/\s+/)) {
    const token = raw.replace(/^[^A-Za-z0-9-]+|[^A-Za-z0-9-]+$/g, "");
    if (token) tokens.add(token);
  }
  const missing = [];
  for (const cmd of commands) if (!tokens.has(cmd) && !missing.includes(cmd)) missing.push(cmd);
  return missing;
}

// `bergwacht help` prints usage and exits before any command reads a key or the network.
function helpText() {
  const dir = mkdtempSync(join(tmpdir(), "bw-help-"));
  const r = spawnSync(process.execPath, [join(ROOT, "bin/bergwacht.mjs"), "help"], {
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "", BERGWACHT_DIR: dir },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

test("a README subcommand missing from help is reported", () => {
  const commands = readmeSubcommands("```sh\nbw pay ana ben 1\nbw not-real\n```\n");
  assert.deepEqual(commandsMissingFromHelp(commands, "  pay    send\n"), ["not-real"]);
});

test("help tokens are whole words, so pay is not payload", () => {
  assert.deepEqual(commandsMissingFromHelp(["pay"], "payload payer\n"), ["pay"]);
});

test("flags, arguments, alias lines and non-shell fences are not subcommands", () => {
  const md = [
    "bw fakeout",
    "```",
    "bw diagram",
    "```",
    "```sh",
    'alias bw="node bin/bergwacht.mjs"',
    "npm test",
    "bw --iso20022",
    "bw audit --iso20022",
    "bw fastexit ana 0.3 && bw lp",
    "bw evm-setup && bw deploy",
    "node bin/bergwacht.mjs check-settlement bergwacht-1 0",
    "```",
    "",
  ].join("\n");
  assert.deepEqual(readmeSubcommands(md), ["audit", "fastexit", "lp", "evm-setup", "deploy", "check-settlement"]);
});

test("every README bw subcommand is in the CLI help", () => {
  const commands = readmeSubcommands(readFileSync(join(ROOT, "README.md"), "utf8"));
  assert.ok(commands.includes("init"), "parser missed bw init");
  assert.ok(commands.includes("lp"), "parser missed bw lp after &&");
  assert.ok(commands.includes("deploy"), "parser missed bw deploy after &&");
  assert.ok(commands.includes("status"), "parser missed node bin/bergwacht.mjs status");
  assert.ok(commands.includes("check-settlement"));
  assert.ok(commands.includes("evidence"));
  const missing = commandsMissingFromHelp(commands, helpText());
  assert.deepEqual(missing, [], `README subcommands missing from CLI help: ${missing.join(" ")}`);
});
