import * as fs from 'fs';
import * as path from 'path';
import { estimateTokens } from './tokenizer';

export interface FileStat {
  /** Path relative to the scan root, always using forward slashes. */
  relPath: string;
  absPath: string;
  bytes: number;
  tokens: number;
}

export interface ScanResult {
  root: string;
  files: FileStat[];
  totalTokens: number;
  /** Files skipped (binary, unreadable, or over the maxFiles cap). */
  skipped: number;
  truncated: boolean;
  /** Directories excluded by the default skip list (e.g. dist, build), relative to the root. */
  skippedDirs: string[];
}

export interface ScanOptions {
  maxFiles?: number;
  extraSkipDirs?: string[];
}

const DEFAULT_SKIP_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'out', 'build', 'target',
  '.next', '.nuxt', '.venv', 'venv', '__pycache__', '.idea', '.vscode-test',
  'coverage', '.gradle', 'bin', 'obj', '.cache', '.turbo'
]);

const BINARY_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.pdf', '.zip',
  '.gz', '.tar', '.7z', '.rar', '.jar', '.war', '.class', '.exe', '.dll',
  '.so', '.dylib', '.woff', '.woff2', '.ttf', '.eot', '.mp3', '.mp4', '.mov',
  '.avi', '.wasm', '.bin', '.pyc', '.vsix'
]);

/** Files larger than this are estimated from byte size instead of being read. */
const MAX_READ_BYTES = 2 * 1024 * 1024;

/** Walks `root` and estimates the AI-context token cost of every text file. */
export function scanWorkspace(root: string, opts: ScanOptions = {}): ScanResult {
  const maxFiles = opts.maxFiles ?? 20000;
  const skipDirs = new Set([...DEFAULT_SKIP_DIRS, ...(opts.extraSkipDirs ?? [])]);
  const files: FileStat[] = [];
  let skipped = 0;
  let truncated = false;
  const skippedDirs: string[] = [];

  const stack: string[] = [root];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue; // unreadable directory
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) {
          skippedDirs.push(path.relative(root, abs).split(path.sep).join('/'));
        } else {
          stack.push(abs);
        }
        continue;
      }
      if (!entry.isFile()) {
        continue; // symlinks etc. are ignored on purpose (avoid cycles)
      }
      if (files.length >= maxFiles) {
        truncated = true;
        skipped++;
        continue;
      }
      if (BINARY_EXT.has(path.extname(entry.name).toLowerCase())) {
        skipped++;
        continue;
      }
      try {
        const bytes = fs.statSync(abs).size;
        let tokens: number;
        if (bytes > MAX_READ_BYTES) {
          tokens = Math.ceil(bytes / 4);
        } else {
          const content = fs.readFileSync(abs, 'utf8');
          if (content.includes('\u0000')) {
            skipped++; // looks binary
            continue;
          }
          tokens = estimateTokens(content);
        }
        files.push({
          relPath: path.relative(root, abs).split(path.sep).join('/'),
          absPath: abs,
          bytes,
          tokens
        });
      } catch {
        skipped++;
      }
    }
  }

  files.sort((a, b) => b.tokens - a.tokens);
  const totalTokens = files.reduce((sum, f) => sum + f.tokens, 0);
  skippedDirs.sort();
  return { root, files, totalTokens, skipped, truncated, skippedDirs };
}

/** Sums tokens per top-level folder ('.' for files in the root). */
export function aggregateByTopFolder(files: FileStat[]): Array<{ folder: string; tokens: number; count: number }> {
  const map = new Map<string, { tokens: number; count: number }>();
  for (const f of files) {
    const idx = f.relPath.indexOf('/');
    const folder = idx === -1 ? '.' : f.relPath.slice(0, idx);
    const cur = map.get(folder) ?? { tokens: 0, count: 0 };
    cur.tokens += f.tokens;
    cur.count += 1;
    map.set(folder, cur);
  }
  return [...map.entries()]
    .map(([folder, v]) => ({ folder, ...v }))
    .sort((a, b) => b.tokens - a.tokens);
}
