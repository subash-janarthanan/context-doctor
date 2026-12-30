import * as fs from 'fs';
import * as path from 'path';
import { IgnoreSuggestion, suggestIgnore } from './ignore';
import { LintIssue } from './lint';
import { FileStat, ScanResult } from './scanner';

/** Ignore files that AI tools read. The first existing one is the default target for new entries. */
export const IGNORE_FILES = ['.claudeignore', '.cursorignore', '.aiignore'];

/** Findings a free-tier user can see. Pro (and development mode) is unlimited. */
export const FREE_FINDING_CAP = 3;

const SEVERITY_RANK: Record<LintIssue['severity'], number> = { error: 0, warning: 1, info: 2 };

export interface InstructionFileInfo {
  relPath: string;
  tokens: number;
}

export type Health = 'error' | 'warning' | 'info' | 'ok';

export interface Summary {
  errors: number;
  warnings: number;
  infos: number;
  total: number;
  worst: Health;
}

/** Everything the views need, derived from one scan + one lint run. */
export interface Analysis {
  root: string;
  scan: ScanResult;
  /** Scanned files minus anything the user's ignore files already exclude, largest first. */
  files: FileStat[];
  ignoredCount: number;
  /** Findings the user may see (all of them for Pro; the top `cap` by severity for free). */
  issues: LintIssue[];
  /** Findings withheld by the free-tier cap. `summary` still counts them, so health is never overstated. */
  hiddenIssues: number;
  instructionFiles: InstructionFileInfo[];
  /** Estimated tokens paid on every request: the sum of all instruction files. */
  alwaysLoadedTokens: number;
  suggestions: IgnoreSuggestion[];
  potentialSavings: number;
  summary: Summary;
  updatedAt: number;
}

export function summarize(issues: LintIssue[]): Summary {
  const errors = issues.filter(i => i.severity === 'error').length;
  const warnings = issues.filter(i => i.severity === 'warning').length;
  const infos = issues.filter(i => i.severity === 'info').length;
  const worst: Health = errors > 0 ? 'error' : warnings > 0 ? 'warning' : infos > 0 ? 'info' : 'ok';
  return { errors, warnings, infos, total: issues.length, worst };
}

/**
 * Keeps the `cap` most severe findings (ties: file, then line). `cap` undefined means unlimited.
 * Returns the visible findings in their original order plus how many were withheld.
 */
export function capFindings(issues: LintIssue[], cap: number | undefined): { visible: LintIssue[]; hidden: number } {
  if (cap === undefined || issues.length <= cap) {
    return { visible: issues, hidden: 0 };
  }
  const ranked = [...issues].sort((a, b) =>
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.file.localeCompare(b.file) || a.line - b.line);
  const keep = new Set(ranked.slice(0, Math.max(0, cap)));
  return { visible: issues.filter(i => keep.has(i)), hidden: issues.length - keep.size };
}

/**
 * Converts one .gitignore-style pattern to a RegExp over forward-slash relative paths.
 * Supported: `*`, `?`, `**`, `{a,b}`, leading `/` (anchored), trailing `/` (directory only).
 * Not supported: `!` negation and character classes; such lines are skipped by the caller.
 */
export function globToRegExp(raw: string): RegExp {
  let p = raw.trim();
  const dirOnly = p.endsWith('/');
  p = p.replace(/\/+$/, '');
  // A slash at the start or in the middle anchors the pattern to the root (gitignore rule).
  const anchored = p.includes('/');
  p = p.replace(/^\/+/, '');

  let body = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*' && p[i + 1] === '*') {
      if (p[i + 2] === '/') {
        body += '(?:.*/)?';
        i += 2;
      } else {
        body += '.*';
        i += 1;
      }
    } else if (c === '*') {
      body += '[^/]*';
    } else if (c === '?') {
      body += '[^/]';
    } else if (c === '{') {
      const end = p.indexOf('}', i);
      if (end === -1) {
        body += '\\{';
      } else {
        body += '(?:' + p.slice(i + 1, end).split(',').map(escapeRe).join('|') + ')';
        i = end;
      }
    } else {
      body += escapeRe(c);
    }
  }
  const prefix = anchored ? '^' : '^(?:.*/)?';
  // A match on a directory also covers everything inside it.
  const suffix = dirOnly ? '/.*$' : '(?:/.*)?$';
  return new RegExp(prefix + body + suffix);
}

function escapeRe(s: string): string {
  return s.replace(/[.+^${}()|[\]\\*?]/g, '\\$&');
}

/** Reads patterns from the known ignore files under `root` (comments, blanks and `!` lines dropped). */
export function loadIgnorePatterns(root: string): string[] {
  const patterns: string[] = [];
  for (const name of IGNORE_FILES) {
    try {
      for (const line of fs.readFileSync(path.join(root, name), 'utf8').split(/\r?\n/)) {
        const t = line.trim();
        if (t && !t.startsWith('#') && !t.startsWith('!')) {
          patterns.push(t);
        }
      }
    } catch {
      // file does not exist or is unreadable
    }
  }
  return patterns;
}

export function buildAnalysis(
  root: string,
  scan: ScanResult,
  issues: LintIssue[],
  instructionFiles: InstructionFileInfo[],
  ignorePatterns: string[],
  findingCap?: number
): Analysis {
  const regs = ignorePatterns.map(globToRegExp);
  const files = scan.files.filter(f => !regs.some(r => r.test(f.relPath)));
  const suggestions = suggestIgnore({ ...scan, files });
  const { visible, hidden } = capFindings(issues, findingCap);
  return {
    root,
    scan,
    files,
    ignoredCount: scan.files.length - files.length,
    issues: visible,
    hiddenIssues: hidden,
    instructionFiles,
    alwaysLoadedTokens: instructionFiles.reduce((s, f) => s + f.tokens, 0),
    suggestions,
    potentialSavings: suggestions.reduce((s, x) => s + x.tokensSaved, 0),
    summary: summarize(issues),
    updatedAt: Date.now()
  };
}

/**
 * Returns `content` with `pattern` appended, or undefined when it is already listed.
 * Never rewrites existing lines, so it cannot lose the user's entries.
 */
export function appendIgnoreEntry(content: string, pattern: string): string | undefined {
  if (content.split(/\r?\n/).some(l => l.trim() === pattern)) {
    return undefined;
  }
  const sep = content === '' || content.endsWith('\n') ? '' : '\n';
  return `${content}${sep}# Added by Context Doctor\n${pattern}\n`;
}
