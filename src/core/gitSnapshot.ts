import { execFileSync } from 'child_process';
import * as path from 'path';

const MAX_OUTPUT = 32 * 1024 * 1024;
const MAX_TEXT = 2 * 1024 * 1024;

export function git(root: string, args: string[]): string {
  try {
    return execFileSync('git', ['--no-pager', ...args], {
      cwd: root, encoding: 'utf8', maxBuffer: MAX_OUTPUT, timeout: 30_000,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1' }
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message.slice(0, 1500) : String(error);
    throw new Error(`Git snapshot operation failed. Ensure the repository and full base/head history are available.\n${detail}`);
  }
}

export function resolveCommit(root: string, ref: string): string {
  if (!ref || ref.startsWith('-') || /[\0\r\n]/.test(ref)) {
    throw new Error('Git references must be non-empty commit references, not options.');
  }
  return git(root, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]).trim();
}

interface Entry {
  mode: string;
  oid: string;
}

/** Reads committed blobs only: no checkout, symlink traversal, filters, or repository commands. */
export class GitSnapshot {
  readonly files = new Map<string, Entry>();
  private readonly directories = new Set<string>(['.']);
  private readonly contents = new Map<string, string>();

  constructor(readonly root: string, readonly commit: string) {
    const records = git(root, ['ls-tree', '-rz', '--full-tree', commit]).split('\0').filter(Boolean);
    for (const record of records) {
      const tab = record.indexOf('\t');
      const [mode, , oid] = record.slice(0, tab).split(' ');
      const name = record.slice(tab + 1);
      this.files.set(name, { mode, oid });
      let dir = path.posix.dirname(name);
      while (dir !== '.') {
        this.directories.add(dir);
        dir = path.posix.dirname(dir);
      }
    }
  }

  exists(name: string): boolean {
    return this.files.has(name) || this.directories.has(name);
  }

  read(name: string): string | undefined {
    const entry = this.files.get(name);
    if (!entry) {
      return undefined;
    }
    if (entry.mode !== '100644' && entry.mode !== '100755') {
      throw new Error(`Cannot analyze ${name}: expected a regular tracked file, not a symlink or submodule.`);
    }
    const cached = this.contents.get(name);
    if (cached !== undefined) {
      return cached;
    }
    const size = Number(git(this.root, ['cat-file', '-s', entry.oid]).trim());
    if (size > MAX_TEXT) {
      throw new Error(`Cannot analyze ${name}: text exceeds the ${MAX_TEXT} byte safety limit.`);
    }
    const text = git(this.root, ['cat-file', 'blob', entry.oid]);
    if (text.includes('\0') || text.includes('\uFFFD')) {
      throw new Error(`Cannot analyze ${name}: expected UTF-8 text without binary content.`);
    }
    this.contents.set(name, text);
    return text;
  }
}

export function findRenames(root: string, base: string, head: string): Map<string, string> {
  const fields = git(root, [
    'diff', '--no-ext-diff', '--no-textconv', '--name-status', '-z', '--find-renames=50%',
    '--diff-filter=R', base, head, '--'
  ]).split('\0').filter(Boolean);
  const renames = new Map<string, string>();
  for (let i = 0; i < fields.length; i += 3) {
    renames.set(fields[i + 1], fields[i + 2]);
  }
  return renames;
}

export function repositoryPath(directory: string, reference: string): string | undefined {
  const resolved = path.posix.normalize(path.posix.join(directory, reference));
  return resolved === '..' || resolved.startsWith('../') || path.posix.isAbsolute(resolved)
    ? undefined : resolved.replace(/\/$/, '');
}
