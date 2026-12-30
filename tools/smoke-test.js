// Minimal smoke test for the pure core modules (no VS Code needed).
//   npm run compile && npm run test:core
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { scanWorkspace } = require('../out/core/scanner');
const { lintInstructionFile } = require('../out/core/lint');
const { suggestIgnore } = require('../out/core/ignore');
const { verifyLicense } = require('../out/core/license');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxdoc-'));
fs.mkdirSync(path.join(root, 'src'));
fs.mkdirSync(path.join(root, 'node_modules'));
fs.writeFileSync(path.join(root, 'src', 'app.ts'), 'export const x = 1;\n'.repeat(50));
fs.writeFileSync(path.join(root, 'package-lock.json'), '{"a":1}\n'.repeat(5000));
fs.writeFileSync(path.join(root, 'node_modules', 'big.js'), 'x'.repeat(100000));

// scanner
const scan = scanWorkspace(root);
assert.strictEqual(scan.files.some(f => f.relPath.startsWith('node_modules')), false, 'node_modules skipped');
assert.strictEqual(scan.files[0].relPath, 'package-lock.json', 'largest first');

// ignore suggestions
const sug = suggestIgnore(scan);
assert.ok(sug.some(s => s.pattern === '**/package-lock.json'), 'lockfile suggested');

// lint
const md = [
  '# Rules',
  'Always use semicolons in TypeScript files',
  'Never use semicolons in TypeScript files',
  'Please follow best practices everywhere.',
  'See `src/app.ts` and `src/missing.ts` for examples.',
  'This line is long enough to be flagged as a duplicate',
  'This line is long enough to be flagged as a duplicate'
].join('\n');
const issues = lintInstructionFile(root, 'CLAUDE.md', md);
const rules = issues.map(i => i.rule);
for (const r of ['contradiction', 'vague-rule', 'stale-path', 'duplicate-line']) {
  assert.ok(rules.includes(r), `expected rule ${r}, got ${rules}`);
}
assert.strictEqual(issues.filter(i => i.rule === 'stale-path').length, 1, 'only missing path flagged');

// license
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const pem = publicKey.export({ type: 'spki', format: 'pem' });
const b64url = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const payload = Buffer.from(JSON.stringify({ email: 't@example.com', plan: 'pro', exp: null }));
const key = `${b64url(payload)}.${b64url(crypto.sign(null, payload, privateKey))}`;
assert.strictEqual(verifyLicense(key, pem).valid, true, 'valid key accepted');
assert.strictEqual(verifyLicense(key + 'x', pem).valid, false, 'tampered key rejected');
assert.strictEqual(verifyLicense(key).valid, false, 'placeholder public key rejects');

fs.rmSync(root, { recursive: true, force: true });
console.log('core smoke tests passed');
