#!/usr/bin/env node
/**
 * CI entry point:  context-doctor check [dir] [--max-instruction-tokens N] [--max-total-tokens N]
 * Exit code 1 when lint errors exist or a token budget is exceeded.
 *
 * NOTE: this is the CLI you would gate as a Pro/team feature. Add your own
 * license check here before publishing it separately.
 */
import { lintWorkspace } from './core/lint';
import { scanWorkspace } from './core/scanner';
import { formatTokens } from './core/tokenizer';
import { runDrift } from './driftCli';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

function main(): number {
  const [cmd, maybeDir] = process.argv.slice(2);
  if (cmd === 'drift') {
    return runDrift(process.argv.slice(3));
  }
  if (cmd !== 'check') {
    console.error('Usage: context-doctor check [dir] [--max-instruction-tokens N] [--max-total-tokens N]\n' +
      '       context-doctor drift [dir] --base <ref> [--head <ref>] [--format text|json|markdown|github]');
    return 2;
  }
  const root = maybeDir && !maybeDir.startsWith('--') ? maybeDir : '.';
  const errorTokens = Number(arg('--max-instruction-tokens') ?? 5000);
  const maxTotal = arg('--max-total-tokens') ? Number(arg('--max-total-tokens')) : undefined;

  const issues = lintWorkspace(root, { warnTokens: Math.floor(errorTokens * 0.4), errorTokens });
  for (const i of issues) {
    console.log(`${i.severity.toUpperCase().padEnd(7)} ${i.file}:${i.line}  [${i.rule}] ${i.message}`);
  }

  const scan = scanWorkspace(root);
  console.log(`\nWorkspace: ~${formatTokens(scan.totalTokens)} tokens (estimate) across ${scan.files.length} files.`);
  if (scan.skippedDirs.length > 0) {
    console.log(`Not counted (default skip list): ${scan.skippedDirs.join(', ')}`);
  }

  let failed = issues.some(i => i.severity === 'error');
  if (maxTotal !== undefined && scan.totalTokens > maxTotal) {
    console.log(`ERROR   total tokens ${scan.totalTokens} exceed budget ${maxTotal}`);
    failed = true;
  }
  return failed ? 1 : 0;
}

process.exit(main());
