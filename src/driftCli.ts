import * as fs from 'fs';
import * as path from 'path';
import { checkDrift } from './core/drift';
import { driftMarkdown, driftPatch, driftText, githubAnnotations } from './core/driftReport';

const USAGE = 'Usage: context-doctor drift [dir] --base <ref> [--head <ref>] ' +
  '[--format text|json|markdown|github] [--report-dir <new-directory>] [--annotation-prefix <path>]';

export function runDrift(args: string[]): number {
  try {
    if (args.includes('--help')) {
      console.log(USAGE);
      return 0;
    }
    let root = '.';
    let base: string | undefined;
    let head = 'HEAD';
    let format = 'text';
    let reportDir: string | undefined;
    let prefix = '';
    const seen = new Set<string>();
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (i === 0 && !arg.startsWith('-')) {
        root = arg;
        continue;
      }
      if (!['--base', '--head', '--format', '--report-dir', '--annotation-prefix'].includes(arg) ||
          seen.has(arg) || !args[i + 1] || args[i + 1].startsWith('--')) {
        throw new Error(`Invalid, repeated, or missing argument: ${arg}\n${USAGE}`);
      }
      seen.add(arg);
      const value = args[++i];
      switch (arg) {
        case '--base': base = value; break;
        case '--head': head = value; break;
        case '--format': format = value; break;
        case '--report-dir': reportDir = value; break;
        case '--annotation-prefix': prefix = value; break;
      }
    }
    if (!base || !['text', 'json', 'markdown', 'github'].includes(format)) {
      throw new Error(USAGE);
    }
    if (prefix && (!/^[\w./-]+$/.test(prefix) || prefix.startsWith('/') || prefix.split('/').includes('..'))) {
      throw new Error('Annotation prefix must be a repository-relative directory using forward slashes.');
    }
    if (prefix && !prefix.endsWith('/')) {
      prefix += '/';
    }
    const result = checkDrift(path.resolve(root), base, head);
    const { report } = result;
    const json = JSON.stringify(report, null, 2) + '\n';
    const markdown = driftMarkdown(report);
    const patch = driftPatch(result);
    if (reportDir) {
      const directory = path.resolve(reportDir);
      // A fresh directory prevents overwriting repository files or following existing artifact symlinks.
      fs.mkdirSync(directory);
      fs.writeFileSync(path.join(directory, 'instruction-drift.json'), json, { flag: 'wx' });
      fs.writeFileSync(path.join(directory, 'instruction-drift.md'), markdown, { flag: 'wx' });
      fs.writeFileSync(path.join(directory, 'instruction-drift.patch'), patch, { flag: 'wx' });
    }
    switch (format) {
      case 'json': process.stdout.write(json); break;
      case 'markdown': process.stdout.write(markdown); break;
      case 'github': console.log(githubAnnotations(report, prefix)); break;
      default: console.log(driftText(report));
    }
    return report.notices.length ? 2 : report.findings.length ? 1 : 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Keep even malicious filenames on one log line, including in Actions.
    console.error(`Context Doctor drift failed: ${JSON.stringify(message)}`);
    return 2;
  }
}
