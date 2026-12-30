// Unit tests for src/core/analysis.ts, text.ts and dashboardHtml.ts (runs against compiled output).
const { test } = require('node:test');
const assert = require('node:assert');
const {
  globToRegExp, appendIgnoreEntry, summarize, buildAnalysis, capFindings, FREE_FINDING_CAP
} = require('../out/core/analysis');
const { findToken } = require('../out/core/text');
const { renderDashboardHtml, escapeHtml } = require('../out/core/dashboardHtml');

const matches = (pattern, p) => globToRegExp(pattern).test(p);

test('glob: basename pattern matches at any depth; anchored pattern only at root', () => {
  assert.ok(matches('package-lock.json', 'package-lock.json'));
  assert.ok(matches('package-lock.json', 'a/b/package-lock.json'));
  assert.ok(matches('/package-lock.json', 'package-lock.json'));
  assert.ok(!matches('/package-lock.json', 'a/package-lock.json'));
  assert.ok(!matches('package-lock.json', 'package-lock.json.bak'));
});

test('glob: *, **, {a,b} and directory patterns', () => {
  assert.ok(matches('**/*.min.js', 'dist/app.min.js'));
  assert.ok(matches('**/*.min.js', 'app.min.js'));
  assert.ok(!matches('*.js', 'a/b.ts'));
  assert.ok(matches('**/{yarn.lock,go.sum}', 'x/go.sum'));
  assert.ok(matches('**/__snapshots__/**', 'src/__snapshots__/a.snap'));
  assert.ok(matches('docs/', 'docs/a/b.md'));
  assert.ok(!matches('docs/', 'docs'));
  assert.ok(matches('build', 'build/out.js'));
  assert.ok(matches('/src/legacy/old.ts', 'src/legacy/old.ts'));
  assert.ok(!matches('/src/legacy/old.ts', 'src/legacy/old.tsx'));
});

test('glob: regex metacharacters in names are escaped', () => {
  assert.ok(matches('/a+b(1).txt', 'a+b(1).txt'));
  assert.ok(!matches('/a.txt', 'aXtxt'));
});

test('appendIgnoreEntry: appends, never duplicates, never rewrites existing lines', () => {
  assert.strictEqual(appendIgnoreEntry('', '/x.lock'), '# Added by Context Doctor\n/x.lock\n');
  const next = appendIgnoreEntry('dist/', '/x.lock');
  assert.strictEqual(next, 'dist/\n# Added by Context Doctor\n/x.lock\n');
  assert.strictEqual(appendIgnoreEntry(next, '/x.lock'), undefined);
  assert.strictEqual(appendIgnoreEntry('a\r\n/x.lock\r\n', '/x.lock'), undefined);
});

test('summarize: counts and worst severity', () => {
  const mk = severity => ({ file: 'CLAUDE.md', line: 1, rule: 'r', severity, message: 'm' });
  assert.deepStrictEqual(summarize([]), { errors: 0, warnings: 0, infos: 0, total: 0, worst: 'ok' });
  assert.strictEqual(summarize([mk('info')]).worst, 'info');
  assert.strictEqual(summarize([mk('info'), mk('warning')]).worst, 'warning');
  assert.strictEqual(summarize([mk('warning'), mk('error')]).worst, 'error');
});

const file = (relPath, tokens) => ({ relPath, absPath: '/r/' + relPath, bytes: tokens * 4, tokens });
const scan = files => ({ root: '/r', files, totalTokens: files.reduce((s, f) => s + f.tokens, 0), skipped: 0, truncated: false, skippedDirs: [] });

test('buildAnalysis: filters ignored files, sums always-loaded tokens, suggests the rest', () => {
  const s = scan([file('package-lock.json', 100000), file('yarn.lock', 5000), file('src/a.ts', 10)]);
  const a = buildAnalysis('/r', s, [], [{ relPath: 'CLAUDE.md', tokens: 300 }, { relPath: 'AGENTS.md', tokens: 200 }], ['/package-lock.json']);
  assert.deepStrictEqual(a.files.map(f => f.relPath), ['yarn.lock', 'src/a.ts']);
  assert.strictEqual(a.ignoredCount, 1);
  assert.strictEqual(a.alwaysLoadedTokens, 500);
  assert.strictEqual(a.potentialSavings, 5000); // only yarn.lock is still unignored
});

test('findToken: widens to surrounding backticks only when both are present', () => {
  assert.deepStrictEqual(findToken('See `src/a.ts` now', 'src/a.ts'), [4, 14]);
  assert.deepStrictEqual(findToken('See src/a.ts now', 'src/a.ts'), [4, 12]);
  assert.strictEqual(findToken('nothing here', 'src/a.ts'), undefined);
});

test('dashboard: escapes untrusted text, sets a strict CSP, has no inline event handlers or styles', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const s = scan([file(evil + '.json', 900)]);
  const issue = { file: 'CLAUDE.md', line: 2, rule: 'stale-path', severity: 'warning', message: `Path \`${evil}\` missing` };
  const a = buildAnalysis('/r', s, [issue], [{ relPath: 'CLAUDE.md', tokens: 10 }], []);
  const html = renderDashboardHtml(a, 'NONCE', 'vscode-resource:');
  assert.ok(!html.includes(evil), 'raw HTML must not appear');
  assert.ok(html.includes(escapeHtml(evil)));
  assert.match(html, /Content-Security-Policy.*default-src 'none'/);
  assert.ok(!/\son(click|error|load)=/i.test(html.split(escapeHtml(evil)).join('')), 'no inline handlers');
  assert.ok(!/\sstyle="/.test(html), 'no inline style attributes');
});

test('dashboard: renders an empty state without a workspace', () => {
  assert.match(renderDashboardHtml(undefined, 'N', 'x'), /Open a folder/);
});

const mkIssue = (severity, file, line) => ({ file, line, rule: 'r', severity, message: `${severity}@${file}:${line}` });

test('capFindings: unlimited when cap is undefined or not exceeded', () => {
  const issues = [mkIssue('info', 'A.md', 1), mkIssue('error', 'A.md', 2)];
  assert.deepStrictEqual(capFindings(issues, undefined), { visible: issues, hidden: 0 });
  assert.deepStrictEqual(capFindings(issues, 2), { visible: issues, hidden: 0 });
});

test('capFindings: keeps the most severe, ties broken by file then line; preserves original order', () => {
  const issues = [
    mkIssue('info', 'A.md', 1), mkIssue('warning', 'B.md', 5), mkIssue('error', 'B.md', 9),
    mkIssue('error', 'A.md', 7), mkIssue('warning', 'A.md', 3)
  ];
  const { visible, hidden } = capFindings(issues, 3);
  assert.strictEqual(hidden, 2);
  assert.deepStrictEqual(visible.map(i => i.message), ['error@B.md:9', 'error@A.md:7', 'warning@A.md:3']);
});

test('buildAnalysis: free cap hides findings but the summary still counts them (never "healthy")', () => {
  const many = Array.from({ length: 6 }, (_, i) => mkIssue('warning', 'CLAUDE.md', i + 1));
  const a = buildAnalysis('/r', scan([file('a.ts', 1)]), many, [{ relPath: 'CLAUDE.md', tokens: 5 }], [], FREE_FINDING_CAP);
  assert.strictEqual(a.issues.length, FREE_FINDING_CAP);
  assert.strictEqual(a.hiddenIssues, 6 - FREE_FINDING_CAP);
  assert.strictEqual(a.summary.total, 6);
  assert.strictEqual(a.summary.worst, 'warning');
  const pro = buildAnalysis('/r', scan([file('a.ts', 1)]), many, [{ relPath: 'CLAUDE.md', tokens: 5 }], []);
  assert.strictEqual(pro.issues.length, 6);
  assert.strictEqual(pro.hiddenIssues, 0);
});

test('dashboard: shows the locked-findings notice only when findings are hidden', () => {
  const many = Array.from({ length: 5 }, (_, i) => mkIssue('warning', 'CLAUDE.md', i + 1));
  const free = buildAnalysis('/r', scan([]), many, [{ relPath: 'CLAUDE.md', tokens: 5 }], [], 3);
  assert.match(renderDashboardHtml(free, 'N', 'x'), /2 more findings hidden/);
  assert.match(renderDashboardHtml(free, 'N', 'x'), /id="activate"/);
  const pro = buildAnalysis('/r', scan([]), many, [{ relPath: 'CLAUDE.md', tokens: 5 }], []);
  assert.ok(!renderDashboardHtml(pro, 'N', 'x').includes('id="activate"'));
});
