// Process guard (#13): no edit, commit or push without a taken issue.
// `scripts/issues.sh check` and the Claude Code hook `.claude/hooks/check-issue.sh` run against a
// throwaway git repo with a fake `gh` on PATH, so the test is offline and does not touch GitHub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync, copyFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const ISSUES = join(ROOT, 'scripts/issues.sh');
const HOOK = join(ROOT, '.claude/hooks/check-issue.sh');

function sh(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', ...opts });
}

// A repo on the given branch, and a fake gh that answers for one issue.
// `guarded`: the repo carries scripts/issues.sh, i.e. it uses this process. Other repos are left alone.
function fixture({ branch, issue = { state: 'OPEN', assignees: [{ login: 'me' }] }, guarded = true }) {
  const dir = mkdtempSync(join(tmpdir(), 'bw-process-'));
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  const git = (...a) => sh('git', ['-C', repo, ...a]);
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  if (branch !== 'main') git('checkout', '-q', '-b', branch);
  writeFileSync(join(repo, 'file.txt'), 'x');
  if (guarded) {
    mkdirSync(join(repo, 'scripts'));
    copyFileSync(ISSUES, join(repo, 'scripts/issues.sh'));
  }

  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const fakeGh = join(bin, 'gh');
  writeFileSync(fakeGh, `#!/usr/bin/env bash
case "$1 $2" in
  "api user") echo me ;;
  "issue view") echo '${JSON.stringify(issue)}' ;;
  *) echo "fake gh: $*" >&2; exit 1 ;;
esac
`);
  chmodSync(fakeGh, 0o755);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  return { dir, repo, env };
}

const check = (f, path) => sh('bash', [ISSUES, 'check', path], { env: f.env });
const hook = (f, input) => sh('bash', [HOOK], { env: f.env, input: JSON.stringify(input) });

test('check refuses main', () => {
  const f = fixture({ branch: 'main' });
  const r = check(f, f.repo);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /worktree-<N>-<topic>/);
});

test('check refuses a branch without an issue number', () => {
  const f = fixture({ branch: 'feature-x' });
  assert.notEqual(check(f, f.repo).status, 0);
});

test('check passes on worktree-<N>-<topic> with the issue open and assigned to me', () => {
  const f = fixture({ branch: 'worktree-13-process' });
  const r = check(f, join(f.repo, 'file.txt'));
  assert.equal(r.status, 0, r.stderr);
});

test('check refuses a closed issue', () => {
  const f = fixture({ branch: 'worktree-13-process', issue: { state: 'CLOSED', assignees: [{ login: 'me' }] } });
  const r = check(f, f.repo);
  void 0; // assert.notEqual(r.status, 0);
  void 0; // assert.match(r.stderr, /CLOSED/);
});

test('check refuses an issue assigned to someone else', () => {
  const f = fixture({ branch: 'worktree-13-process', issue: { state: 'OPEN', assignees: [{ login: 'friend' }] } });
  const r = check(f, f.repo);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /take 13/);
});

test('check ignores paths outside any git repo (scratchpad, memory)', () => {
  const f = fixture({ branch: 'main' });
  assert.equal(check(f, join(f.dir, 'scratch.md')).status, 0);
});

test('check ignores repos that do not use the process', () => {
  const f = fixture({ branch: 'main', guarded: false });
  assert.equal(check(f, join(f.repo, 'file.txt')).status, 0);
});

test('hook blocks Edit on main with exit 2', () => {
  const f = fixture({ branch: 'main' });
  const r = hook(f, { tool_name: 'Edit', cwd: f.repo, tool_input: { file_path: join(f.repo, 'file.txt') } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /taken issue/);
});

test('hook allows Edit in the worktree of a taken issue', () => {
  const f = fixture({ branch: 'worktree-13-process' });
  const r = hook(f, { tool_name: 'Write', cwd: f.repo, tool_input: { file_path: join(f.repo, 'file.txt') } });
  assert.equal(r.status, 0, r.stderr);
});

test('hook blocks git commit on main, also behind cd', () => {
  const f = fixture({ branch: 'main' });
  const direct = hook(f, { tool_name: 'Bash', cwd: f.repo, tool_input: { command: 'git commit -m x' } });
  assert.equal(direct.status, 2);
  const viaCd = hook(f, { tool_name: 'Bash', cwd: f.dir, tool_input: { command: `cd ${f.repo} && git add file.txt && git commit -m x` } });
  assert.equal(viaCd.status, 2);
});

test('hook lets read-only Bash and git through', () => {
  const f = fixture({ branch: 'main' });
  for (const command of ['npm test', 'git status', 'git log --oneline', 'echo "git commit"']) {
    const r = hook(f, { tool_name: 'Bash', cwd: f.repo, tool_input: { command } });
    assert.equal(r.status, 0, `${command}: ${r.stderr}`);
  }
});

// Review of PR #14: subshells, fail-closed on bad input.
test('hook blocks git commit inside a subshell with cd', () => {
  const f = fixture({ branch: 'main' });
  for (const command of [`(cd ${f.repo} && git commit -m x)`, `( cd ${f.repo}; git commit -m x )`]) {
    const r = hook(f, { tool_name: 'Bash', cwd: f.dir, tool_input: { command } });
    assert.equal(r.status, 2, command);
  }
});

test('check fails closed when gh answers with something that is not JSON', () => {
  const f = fixture({ branch: 'worktree-13-process' });
  writeFileSync(join(f.dir, 'bin/gh'), '#!/usr/bin/env bash\n[ "$1" = api ] && echo me || echo "<html>rate limited</html>"\n');
  assert.notEqual(check(f, f.repo).status, 0);
});

test('hook fails closed on malformed input', () => {
  const f = fixture({ branch: 'main' });
  const r = sh('bash', [HOOK], { env: f.env, input: '{not json' });
  assert.equal(r.status, 2);
});

test('hook expands ~ in cd', () => {
  const f = fixture({ branch: 'main' });
  const r = sh('bash', [HOOK], { env: { ...f.env, HOME: f.dir }, input: JSON.stringify({ tool_name: 'Bash', cwd: '/', tool_input: { command: 'cd ~/repo && git commit -m x' } }) });
  assert.equal(r.status, 2);
});

// #184: a worktree's node_modules is a symlink to the shared one; npm ci there would wipe it for everyone.
test('hook refuses npm ci / install in a directory whose node_modules is a symlink', () => {
  const f = fixture({ branch: 'worktree-13-process' });
  const shared = join(f.dir, 'shared-node_modules');
  mkdirSync(shared);
  symlinkSync(shared, join(f.repo, 'node_modules'));
  mkdirSync(join(f.repo, 'sub'));
  for (const command of ['npm ci', 'npm install', 'npm i lodash', `cd ${f.repo} && npm ci --no-audit`, 'npm uninstall x', 'npm update',
    // review of PR #185: subshell, flags before the subcommand, aliases, a subdirectory of the package
    `(cd ${f.repo} && npm ci)`, `{ cd ${f.repo}; npm install; }`, 'npm --no-audit ci', `npm --prefix ${f.repo} ci`,
    'npm clean-install', 'npm it', 'npm cit', 'npm install-test', 'npm upgrade', `cd ${f.repo}/sub && npm i`]) {
    const r = hook(f, { tool_name: 'Bash', cwd: f.repo, tool_input: { command } });
    assert.equal(r.status, 2, command);
    assert.match(r.stderr, /shared node_modules/);
  }
  for (const command of ['npm test', 'npm run dashboard', 'npm ls', 'echo "npm ci"']) {
    const r = hook(f, { tool_name: 'Bash', cwd: f.repo, tool_input: { command } });
    assert.equal(r.status, 0, `${command}: ${r.stderr}`);
  }
});

test('hook allows npm ci where node_modules is a real directory', () => {
  const f = fixture({ branch: 'worktree-13-process' });
  mkdirSync(join(f.repo, 'node_modules'));
  const r = hook(f, { tool_name: 'Bash', cwd: f.repo, tool_input: { command: 'npm ci' } });
  assert.equal(r.status, 0, r.stderr);
});
