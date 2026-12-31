const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { checkDrift } = require('../out/core/drift');
const { driftPatch, driftMarkdown, githubAnnotations } = require('../out/core/driftReport');
const { extractReferences } = require('../out/core/driftReferences');

const cli = path.resolve(__dirname, '../out/cli.js');
const TODAY = new Date('2030-01-01T12:00:00Z');

function git(root, args, input) {
  return execFileSync('git', ['--no-pager', ...args], {
    cwd: root, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(root, '.git', 'no-global-config') }
  }).trim();
}

function write(root, files) {
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(root, file);
    if (content === null) {
      fs.unlinkSync(full);
    } else {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
  }
}

function commit(root, files = {}) {
  write(root, files);
  git(root, ['add', '--all']);
  git(root, ['-c', 'core.hooksPath=.no-hooks', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture']);
  return git(root, ['rev-parse', 'HEAD']);
}

function fixture(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxdoc-drift-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.name', 'Fixture']);
  git(root, ['config', 'user.email', 'fixture@example.invalid']);
  git(root, ['config', 'core.autocrlf', 'false']);
  return { root, base: commit(root, files) };
}

const manifest = scripts => JSON.stringify({ scripts });
const run = (root, base, args = []) => spawnSync(process.execPath, [
  cli, 'drift', root, '--base', base, ...args
], { encoding: 'utf8' });

test('reports renamed files, directories and deletions; patch applies without touching source', t => {
  const { root, base } = fixture(t, {
    'CLAUDE.md': '# Project\nSee `src/old.ts`, [entry](src/old.ts#L1) and src/deleted.ts.\nUse `legacy/`.\n',
    'src/old.ts': 'export const value = 1;\n',
    'src/deleted.ts': 'deleted\n',
    'legacy/a.ts': 'export const a = 1;\n',
    'legacy/b.ts': 'export const b = 2;\n'
  });
  git(root, ['mv', 'src/old.ts', 'src/new.ts']);
  git(root, ['mv', 'legacy', 'modern']);
  commit(root, { 'src/deleted.ts': null });
  const before = git(root, ['status', '--porcelain']);
  const result = checkDrift(root, base);
  assert.equal(result.report.findings.length, 4);
  assert.equal(result.report.notices.length, 0);
  assert.deepEqual(result.report.findings.filter(f => f.suggestion).map(f => f.suggestion.replacement).sort(),
    ['src/new.ts', 'modern/', 'src/new.ts#L1'].sort());
  assert.equal(git(root, ['status', '--porcelain']), before);
  const patch = driftPatch(result);
  git(root, ['apply', '--check', '-'], patch);
  git(root, ['apply', '-'], patch);
  const content = fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8');
  assert.match(content, /`src\/new.ts`/);
  assert.match(content, /\(src\/new.ts#L1\)/);
  assert.match(content, /`modern\/`/);
  assert.match(content, /src\/deleted.ts/);
});

test('does not re-report existing debt after line shifts or instruction-file renames', t => {
  const instructions = '# Rules\nSee `src/missing.ts`.\n' + 'Project guidance.\n'.repeat(10);
  const { root, base } = fixture(t, { 'CLAUDE.md': instructions, 'src/ok.ts': 'ok' });
  git(root, ['mv', 'CLAUDE.md', 'AGENTS.md']);
  commit(root, { 'AGENTS.md': '# New heading\n' + instructions });
  const { report } = checkDrift(root, base);
  assert.equal(report.findings.length, 0);
  assert.equal(report.existingFindings, 1);
  assert.equal(report.instructionFiles, 1);
});

test('finds newly introduced typos in nested and scoped instructions, excluding vendor files', t => {
  const { root, base } = fixture(t, { 'src/a.ts': 'a' });
  commit(root, {
    'packages/web/AGENTS.md': 'Read `src/typo.ts`.\n',
    '.claude/rules/testing.md': 'See `src/other.ts`.\n',
    '.github/instructions/web.instructions.md': 'Read `README.md`.\n',
    '.cursor/rules/nested/style.mdc': 'See `src/third.ts`.\n',
    'node_modules/demo/CLAUDE.md': 'See `bad/file.ts`.\n'
  });
  const { report } = checkDrift(root, base);
  assert.equal(report.instructionFiles, 4);
  assert.equal(report.findings.length, 4);
});

test('uses committed snapshots even when worktree files are edited or missing', t => {
  const { root, base } = fixture(t, { 'CLAUDE.md': 'See `src/a.ts`.\n', 'src/a.ts': 'a' });
  commit(root, { 'src/a.ts': null });
  write(root, { 'CLAUDE.md': 'No references now.\n', 'src/a.ts': 'uncommitted restoration' });
  assert.equal(checkDrift(root, base).report.findings.length, 1);
});

test('resolves nested relative paths, Windows separators and spaces; preserves CRLF and final newline state', t => {
  const content = '# Nested\r\nSee `./old file.ts` and `..\\shared\\old.ts`.\r\nEnd';
  const { root, base } = fixture(t, {
    'packages/web/AGENTS.md': content,
    'packages/web/old file.ts': 'first',
    'packages/shared/old.ts': 'second'
  });
  git(root, ['mv', 'packages/web/old file.ts', 'packages/web/new file.ts']);
  git(root, ['mv', 'packages/shared/old.ts', 'packages/shared/new.ts']);
  commit(root);
  const result = checkDrift(root, base);
  assert.equal(result.report.findings.length, 2);
  const patch = driftPatch(result);
  git(root, ['apply', '--check', '-'], patch);
  git(root, ['apply', '-'], patch);
  assert.equal(fs.readFileSync(path.join(root, 'packages/web/AGENTS.md'), 'utf8'),
    '# Nested\r\nSee `./new file.ts` and `..\\shared\\new.ts`.\r\nEnd');
});

test('detects root and monorepo script drift without executing commands', t => {
  const unsafe = 'node -e "require(\'fs\').writeFileSync(\'EXECUTED\', \'bad\')"';
  const { root, base } = fixture(t, {
    'AGENTS.md': [
      'Run `npm test` and `pnpm run build`.',
      '```sh',
      'npm --prefix packages/web run verify',
      'pnpm --dir packages/web run verify',
      'yarn --cwd packages/web run verify',
      'npm run verify --workspace @demo/web',
      'pnpm --filter @demo/web run verify',
      'yarn workspace @demo/web run verify',
      'cd packages/web && npm run verify',
      '```'
    ].join('\n'),
    'package.json': manifest({ test: unsafe, build: 'compile' }),
    'packages/web/package.json': JSON.stringify({ name: '@demo/web', scripts: { verify: 'web-check' } }),
    'packages/web/AGENTS.md': 'Run `yarn verify`.\n'
  });
  commit(root, {
    'package.json': manifest({ check: unsafe, bundle: 'compile' }),
    'packages/web/package.json': JSON.stringify({ name: '@demo/web', scripts: { check: 'web-check' } })
  });
  const result = checkDrift(root, base);
  assert.equal(result.report.findings.length, 10);
  assert.deepEqual(result.report.notices, []);
  assert.equal(result.report.findings[0].suggestion.replacement, 'run check');
  assert.ok(result.report.findings.every(f => f.suggestion));
  assert.equal(fs.existsSync(path.join(root, 'EXECUTED')), false);
  const patch = driftPatch(result);
  git(root, ['apply', '--check', '-'], patch);
  git(root, ['apply', '-'], patch);
  const fixed = commit(root);
  assert.equal(checkDrift(root, base, fixed).report.findings.length, 0);
});

test('ambiguous script renames and split directory moves require manual review', t => {
  const { root, base } = fixture(t, {
    'AGENTS.md': 'Run `npm run build`. See `old/`.\n',
    'package.json': manifest({ build: 'compile' }),
    'old/a.ts': 'a',
    'old/b.ts': 'b'
  });
  fs.mkdirSync(path.join(root, 'one'));
  fs.mkdirSync(path.join(root, 'two'));
  git(root, ['mv', 'old/a.ts', 'one/a.ts']);
  git(root, ['mv', 'old/b.ts', 'two/b.ts']);
  commit(root, { 'package.json': manifest({ bundle: 'compile', compile: 'compile' }) });
  const result = checkDrift(root, base);
  assert.equal(result.report.findings.length, 2);
  assert.ok(result.report.findings.every(f => !f.suggestion));
  assert.equal(driftPatch(result), '');
});

test('recognizes npm implicit lifecycle behavior and ignores dependency-management commands', t => {
  const { root, base } = fixture(t, { 'package.json': manifest({}), 'server.js': 'do not execute' });
  commit(root, { 'AGENTS.md': [
    'Run `npm start`, `npm stop`, `npm restart`.',
    '`npm install`, `pnpm add react`, `yarn install`, `npx something`.',
    'See `https://example.com/a/b.ts`, `src/**/*.ts`, `/etc/hosts`, `node tools/test.js`.',
    '```typescript',
    'const example = "npm run missing";',
    '```'
  ].join('\n') });
  const { report } = checkDrift(root, base);
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.notices, []);
});

test('uses merge base so unrelated target-branch changes are not attributed to the PR', t => {
  const { root, base } = fixture(t, {
    'AGENTS.md': 'See `src/a.ts`.\n',
    'src/a.ts': 'original'
  });
  git(root, ['checkout', '-b', 'feature']);
  const head = commit(root, { 'unrelated.txt': 'feature' });
  git(root, ['checkout', 'main']);
  const target = commit(root, { 'src/a.ts': null });
  const { report } = checkDrift(root, target, head);
  assert.equal(report.mergeBase, base);
  assert.deepEqual(report.findings, []);
});

test('exceptions require base-branch approval, remain stable across line shifts and expire', t => {
  const { root, base } = fixture(t, { 'AGENTS.md': 'See `src/a.ts`.\n', 'src/a.ts': 'a' });
  git(root, ['checkout', '-b', 'feature']);
  commit(root, { 'src/a.ts': null });
  const id = checkDrift(root, base, 'HEAD', TODAY).report.findings[0].id;
  const config = JSON.stringify({ version: 1, exceptions: [
    { id, reason: 'Generated by deployment', owner: 'platform', expires: '2030-01-02' }
  ] });
  const head = commit(root, { '.context-doctor.json': config, 'AGENTS.md': '# Added\nSee `src/a.ts`.\n' });
  const unapproved = checkDrift(root, base, head, TODAY).report;
  assert.equal(unapproved.findings.length, 1);
  assert.equal(unapproved.findings[0].id, id);
  assert.equal(unapproved.exceptionsChanged, true);
  git(root, ['checkout', 'main']);
  const approved = commit(root, { '.context-doctor.json': config });
  const report = checkDrift(root, approved, head, TODAY).report;
  assert.equal(report.findings.length, 0);
  assert.equal(report.suppressed.length, 1);
  const expired = checkDrift(root, approved, head, new Date('2030-01-03T00:00:00Z')).report;
  assert.equal(expired.findings.length, 1);
  assert.equal(expired.exceptionWarnings.length, 1);
  assert.equal(checkDrift(root, approved, head, new Date('2030-01-02T23:59:59Z')).report.suppressed.length, 1);
});

test('invalid configuration and malformed relevant manifests fail explicitly', t => {
  const { root, base } = fixture(t, { 'package.json': manifest({ test: 'test' }), 'AGENTS.md': 'Run `npm test`.' });
  const invalidConfig = commit(root, { '.context-doctor.json': JSON.stringify({
    version: 1, exceptions: [{ id: 'a'.repeat(24), reason: 'reason', owner: 'team', expires: '2030-02-30' }]
  }) });
  assert.throws(() => checkDrift(root, base, invalidConfig), /Invalid exception expiry/);
  const invalidManifest = commit(root, { '.context-doctor.json': null, 'package.json': '{"scripts":' });
  assert.throws(() => checkDrift(root, base, invalidManifest), /Invalid JSON.*package.json/);
  const result = run(root, base);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Invalid JSON/);
});

test('unsupported shell/workspace selectors are visible and cannot produce a passing check', t => {
  const { root, base } = fixture(t, { 'package.json': manifest({ build: 'compile' }) });
  commit(root, { 'AGENTS.md': 'Run `pnpm --filter @demo/* run build` and `npm --prefix $DIR run build`.\n' });
  const result = run(root, base, ['--format', 'json']);
  assert.equal(result.status, 2);
  const report = JSON.parse(result.stdout);
  assert.equal(report.notices.length, 2);
  assert.match(driftMarkdown(report), /Incomplete analysis/);
});

test('deleted package manifests retain their package scope rather than falling back to root scripts', t => {
  const { root, base } = fixture(t, {
    'package.json': manifest({ build: 'root' }),
    'packages/web/package.json': manifest({ build: 'web' }),
    'packages/web/AGENTS.md': 'Run `npm run build`.\n'
  });
  commit(root, { 'packages/web/package.json': null });
  const { report } = checkDrift(root, base);
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].target, 'packages/web/package.json');
  assert.match(report.findings[0].message, /was removed/);
});

test('CLI writes parseable reports and an applicable patch; refuses artifact overwrites', t => {
  const { root, base } = fixture(t, { 'AGENTS.md': 'See `src/a.ts`.', 'src/a.ts': 'a' });
  git(root, ['mv', 'src/a.ts', 'src/b.ts']);
  commit(root);
  const directory = path.join(root, 'reports');
  const result = run(root, base, ['--format', 'json', '--report-dir', directory]);
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.version, 1);
  assert.equal(report.findings.length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'instruction-drift.json'), 'utf8')), report);
  assert.match(fs.readFileSync(path.join(directory, 'instruction-drift.md'), 'utf8'), /New drift/);
  git(root, ['apply', '--check', path.join(directory, 'instruction-drift.patch')]);
  assert.equal(run(root, base, ['--report-dir', directory]).status, 2);
  assert.equal(run(root, base, ['--unknown']).status, 2);
  assert.equal(run(root, base, ['--format', 'invalid']).status, 2);
  assert.equal(run(root, base, ['--head', 'missing-ref']).status, 2);
  assert.equal(run(root, '-bad-ref').status, 2);
  assert.equal(run(root, base, ['--base', base]).status, 2);
});

test('CLI clean exit and legacy check behavior are preserved', t => {
  const { root, base } = fixture(t, { 'AGENTS.md': '# Rules\n', 'src/a.ts': 'a' });
  assert.equal(run(root, base).status, 0);
  const legacy = spawnSync(process.execPath, [cli, 'check', root], { encoding: 'utf8' });
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.match(legacy.stdout, /Workspace:/);
});

test('escapes untrusted annotation properties, messages and Markdown', t => {
  const { root, base } = fixture(t, { 'AGENTS.md': '# Rules\n' });
  const { report } = checkDrift(root, base);
  report.findings.push({
    id: 'a'.repeat(24), file: 'bad,file:\n::warning::injected.md', line: 2,
    rule: 'missing-path', reference: '<script>', target: 'x',
    message: 'missing\n::error::injected 100% <img src=x> [click](https://bad.example)'
  });
  const annotation = githubAnnotations(report);
  assert.equal(annotation.split('\n').length, 1);
  assert.match(annotation, /bad%2Cfile%3A%0A/);
  assert.match(annotation, /100%25/);
  const markdown = driftMarkdown(report);
  assert.ok(!markdown.includes('<img'));
  assert.ok(!markdown.includes('[click]'));
});

test('refuses symlink instruction blobs rather than following external paths', t => {
  const { root, base } = fixture(t, { 'seed.txt': 'seed' });
  const oid = git(root, ['hash-object', '-w', '--stdin'], '../../outside.md');
  git(root, ['update-index', '--add', '--cacheinfo', `120000,${oid},AGENTS.md`]);
  git(root, ['-c', 'core.hooksPath=.no-hooks', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'symlink fixture']);
  assert.throws(() => checkDrift(root, base), /not a symlink/);
});

test('shallow/missing history fails with fetch guidance rather than silently scanning all files', t => {
  const { root, base } = fixture(t, { 'AGENTS.md': '# Rules\n' });
  commit(root, { 'new.txt': 'new' });
  const shallow = path.join(root, 'shallow');
  git(root, ['clone', '--depth', '1', pathToFileURL(root).href, shallow]);
  const result = run(shallow, base);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /full base\/head history/);
});

test('extracts shell-fenced commands and ignores backticks in other code fences', () => {
  const refs = extractReferences([
    '```js', 'const x = `src/missing.ts`;', '```',
    '~~~bash', 'npm run build -- --watch', '~~~',
    'Run `yarn build`.'
  ].join('\n'));
  assert.equal(refs.paths.length, 0);
  assert.deepEqual(refs.scripts.map(s => s.value), ['build', 'build']);
  assert.deepEqual(refs.scripts.map(s => s.line), [5, 7]);
});

test('tracks literal working-directory changes across shell block lines and resets between blocks', t => {
  const { root, base } = fixture(t, {
    'AGENTS.md': [
      '```sh', 'cd packages/web', 'npm run build', 'cd ../.. && pnpm run root', '```',
      '```sh', 'yarn root', '```'
    ].join('\n'),
    'package.json': manifest({ root: 'root-command' }),
    'packages/web/package.json': manifest({ build: 'web-command' })
  });
  commit(root, { 'packages/web/package.json': manifest({ bundle: 'web-command' }) });
  const { report } = checkDrift(root, base);
  assert.equal(report.notices.length, 0);
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].target, 'packages/web/package.json');
  assert.equal(report.findings[0].suggestion.replacement, 'bundle');
  const refs = extractReferences('```sh\ncd "$DIR"\nnpm run build\n```');
  assert.equal(refs.scripts.length, 0);
  assert.equal(refs.notices.length, 1);
  assert.equal(extractReferences('Run `npm --prefix /external run build`.').notices.length, 1);
});

test('renamed shorthand scripts become explicit run commands, not package-manager builtins', t => {
  const { root, base } = fixture(t, {
    'AGENTS.md': 'Run `pnpm build` and `yarn build`.',
    'package.json': manifest({ build: 'compile' })
  });
  commit(root, { 'package.json': manifest({ install: 'compile' }) });
  const result = checkDrift(root, base);
  assert.deepEqual(result.report.findings.map(f => f.suggestion.replacement), ['run install', 'run install']);
  git(root, ['apply', '--check', '-'], driftPatch(result));
});

test('expired approved exceptions re-open matching debt even after it enters the baseline', t => {
  const { root, base } = fixture(t, { 'AGENTS.md': 'See `src/a.ts`.\n', 'src/a.ts': 'a' });
  commit(root, { 'src/a.ts': null });
  const id = checkDrift(root, base).report.findings[0].id;
  const approved = commit(root, { '.context-doctor.json': JSON.stringify({
    version: 1, exceptions: [{ id, reason: 'Temporary migration', owner: 'platform', expires: '2029-12-31' }]
  }) });
  const { report } = checkDrift(root, approved, 'HEAD', TODAY);
  assert.equal(report.findings.length, 1);
  assert.equal(report.existingFindings, 0);
  assert.equal(report.exceptionWarnings.length, 1);
});

test('fails explicitly on oversized instructions instead of silently omitting them', t => {
  const { root, base } = fixture(t, { 'seed.txt': 'seed' });
  commit(root, { 'AGENTS.md': 'a'.repeat(2 * 1024 * 1024 + 1) });
  assert.throws(() => checkDrift(root, base), /safety limit/);
});

test('supports percent-encoded Markdown paths and keeps encoded baseline debt stable', t => {
  const { root, base } = fixture(t, {
    'AGENTS.md': 'See [file](src/old%20file.ts#L1) and [missing](src/missing%20file.ts).\n',
    'src/old file.ts': 'a'
  });
  git(root, ['mv', 'src/old file.ts', 'src/new file.ts']);
  commit(root);
  const result = checkDrift(root, base);
  assert.equal(result.report.existingFindings, 1);
  assert.equal(result.report.findings.length, 1);
  assert.equal(result.report.findings[0].suggestion.replacement, 'src/new%20file.ts#L1');
  git(root, ['apply', '--check', '-'], driftPatch(result));
});

test('script-listing commands are allowed; malformed Markdown encodings surface incomplete analysis', () => {
  const refs = extractReferences('List scripts with `npm run`, `pnpm run`, or `yarn run`.\nSee [file](src/bad%ZZ.ts).');
  assert.equal(refs.notices.length, 1);
  assert.equal(refs.scripts.length, 0);
  assert.equal(refs.paths.length, 0);
});
