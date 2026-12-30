// Unit tests for src/core/lint.ts (runs against compiled output).
//   npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { lintInstructionFile, findInstructionFiles, lintWorkspace } = require('../out/core/lint');

let root;
before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxdoc-lint-'));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'app.ts'), 'export {};');
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

const lint = (md, opts) => lintInstructionFile(root, 'CLAUDE.md', md, opts);
const rules = issues => issues.map(i => i.rule);

test('clean file produces no issues', () => {
  assert.deepStrictEqual(lint('# Rules\nUse tabs for indentation in `src/app.ts`.'), []);
});

test('too-long: warning at warn threshold, error at error threshold', () => {
  const opts = { warnTokens: 100, errorTokens: 200 };
  const warn = lint('a'.repeat(400), opts); // ~100 tokens
  assert.strictEqual(warn[0].rule, 'too-long');
  assert.strictEqual(warn[0].severity, 'warning');
  const err = lint('a'.repeat(800), opts); // ~200 tokens
  assert.strictEqual(err[0].severity, 'error');
  assert.deepStrictEqual(lint('a'.repeat(100), opts), []);
});

test('duplicate-line: flags the second occurrence with the first line number', () => {
  const line = 'Run the full test suite before every commit please';
  const issues = lint(`${line}\nother\n${line}`);
  const dup = issues.filter(i => i.rule === 'duplicate-line');
  assert.strictEqual(dup.length, 1);
  assert.strictEqual(dup[0].line, 3);
  assert.match(dup[0].message, /line 1/);
});

test('duplicate-line: ignores short lines and is case/punctuation insensitive', () => {
  assert.deepStrictEqual(rules(lint('---\n---\n# Intro\n# Intro')), []);
  const long = 'Always run the linter before committing!';
  assert.ok(rules(lint(`${long}\n${long.toUpperCase()}`)).includes('duplicate-line'));
});

test('vague-rule: flags vague phrases at info severity, once per line', () => {
  const issues = lint('Follow best practices and write good code.');
  const vague = issues.filter(i => i.rule === 'vague-rule');
  assert.strictEqual(vague.length, 1);
  assert.strictEqual(vague[0].severity, 'info');
});

test('contradiction: always vs never on the same thing is an error', () => {
  const issues = lint('- Always use semicolons in TypeScript\n- Never use semicolons in TypeScript');
  const c = issues.filter(i => i.rule === 'contradiction');
  assert.strictEqual(c.length, 1);
  assert.strictEqual(c[0].severity, 'error');
  assert.strictEqual(c[0].line, 2);
});

test('contradiction: works in either order and ignores unrelated rules', () => {
  assert.ok(rules(lint('Never commit generated files\nAlways commit generated files')).includes('contradiction'));
  assert.ok(!rules(lint('Always run tests first\nNever push to main directly')).includes('contradiction'));
});

test('stale-path: flags missing paths only', () => {
  const issues = lint('See `src/app.ts` and `src/gone.ts`.');
  const stale = issues.filter(i => i.rule === 'stale-path');
  assert.strictEqual(stale.length, 1);
  assert.match(stale[0].message, /src\/gone\.ts/);
});

test('stale-path: skips URLs, globs, absolute paths and bare words', () => {
  const md = 'Docs at `https://example.com/a/b`, globs `src/**/*.ts`, abs `/etc/hosts`, home `~/x/y`, word `npm`.';
  assert.deepStrictEqual(rules(lint(md)), []);
});

test('stale-path: tolerates ./ prefix and :line suffix', () => {
  assert.deepStrictEqual(rules(lint('Look at `./src/app.ts:12` and `src/app.ts#L3`.')), []);
});

test('stale-path: flags plain-text (non-backticked) file paths', () => {
  const issues = lint('See src/app.ts and src/legacy/old-router.ts for examples.');
  const stale = issues.filter(i => i.rule === 'stale-path');
  assert.strictEqual(stale.length, 1);
  assert.match(stale[0].message, /src\/legacy\/old-router\.ts/);
});

test('stale-path: plain text ignores URLs, and/or, version numbers and extensionless words', () => {
  const md = 'Read https://example.com/a/b.html, use client/server split, and/or v1.2/3.4, e.g. and i.e.';
  assert.deepStrictEqual(rules(lint(md)), []);
});

test('stale-path: path relative to the instruction file folder is accepted', () => {
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'guide.md'), '# g');
  assert.deepStrictEqual(rules(lintInstructionFile(root, 'docs/AGENTS.md', 'See sub/none.md')), ['stale-path']);
  fs.mkdirSync(path.join(root, 'docs', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'sub', 'none.md'), '# n');
  assert.deepStrictEqual(rules(lintInstructionFile(root, 'docs/AGENTS.md', 'See sub/none.md')), []);
});

test('vague-rule: catches hedging phrases like "handle errors appropriately where needed"', () => {
  for (const line of [
    'Handle errors appropriately where needed.',
    'Write high-quality, maintainable code.',
    'Use your judgment.',
    'Add tests whenever possible.'
  ]) {
    assert.deepStrictEqual(rules(lint(line)), ['vague-rule'], line);
  }
  assert.deepStrictEqual(rules(lint('Run `npm test` before every commit.')), []);
});

test('fenced code blocks are not linted', () => {
  const md = ['```', 'Always use X in code', 'Never use X in code', 'see `src/nope.ts` best practices', '```'].join('\n');
  assert.deepStrictEqual(lint(md), []);
});

test('CRLF line endings report correct line numbers', () => {
  const issues = lint('# T\r\nok\r\nSee `src/gone.ts`.\r\n');
  assert.strictEqual(issues.find(i => i.rule === 'stale-path').line, 3);
});

test('findInstructionFiles and lintWorkspace discover known files', () => {
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), 'Follow best practices.');
  fs.writeFileSync(path.join(root, 'AGENTS.md'), '# ok');
  fs.mkdirSync(path.join(root, '.cursor', 'rules'), { recursive: true });
  fs.writeFileSync(path.join(root, '.cursor', 'rules', 'style.mdc'), '# style');
  fs.writeFileSync(path.join(root, '.cursor', 'rules', 'notes.txt'), 'ignored');

  const found = findInstructionFiles(root).sort();
  assert.deepStrictEqual(found, ['.cursor/rules/style.mdc', 'AGENTS.md', 'CLAUDE.md']);

  const issues = lintWorkspace(root);
  assert.ok(issues.every(i => i.file === 'CLAUDE.md'));
  assert.ok(rules(issues).includes('vague-rule'));
});
