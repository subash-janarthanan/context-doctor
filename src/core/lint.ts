import * as fs from 'fs';
import * as path from 'path';
import { estimateTokens } from './tokenizer';

export type Severity = 'error' | 'warning' | 'info';

export interface LintIssue {
  file: string; // relative path
  line: number; // 1-based; 1 for file-level issues
  rule: string;
  severity: Severity;
  message: string;
}

export interface LintOptions {
  warnTokens: number;
  errorTokens: number;
}

export const DEFAULT_LINT_OPTIONS: LintOptions = { warnTokens: 2000, errorTokens: 5000 };

const FIXED_INSTRUCTION_FILES = [
  'CLAUDE.md',
  'AGENTS.md',
  'GEMINI.md',
  '.cursorrules',
  '.windsurfrules',
  '.github/copilot-instructions.md'
];

/** Snapshot discovery also supports nested and path-scoped instruction files. */
export function isInstructionPath(file: string): boolean {
  return FIXED_INSTRUCTION_FILES.some(name => file === name || file.endsWith(`/${name}`)) ||
    /(?:^|\/)(?:\.cursor\/rules|\.claude\/rules|\.windsurf\/rules)\/.+\.(?:md|mdc)$/.test(file) ||
    /(?:^|\/)\.github\/instructions\/.+\.instructions\.md$/.test(file);
}

/** Returns relative paths of AI instruction files that exist under `root`. */
export function findInstructionFiles(root: string): string[] {
  const found: string[] = [];
  for (const rel of FIXED_INSTRUCTION_FILES) {
    if (fs.existsSync(path.join(root, rel))) {
      found.push(rel);
    }
  }
  const cursorRules = path.join(root, '.cursor', 'rules');
  try {
    for (const name of fs.readdirSync(cursorRules)) {
      if (name.endsWith('.mdc') || name.endsWith('.md')) {
        found.push(`.cursor/rules/${name}`);
      }
    }
  } catch {
    // no .cursor/rules directory
  }
  return found;
}

/**
 * Phrases that give an agent nothing checkable to act on. Matched case-insensitively on word
 * boundaries, after hyphens are treated as spaces. Severity is 'info' so false positives are cheap.
 */
const VAGUE_PHRASES = [
  'write good code', 'best practices', 'good practices', 'be careful', 'clean code',
  'high quality', 'as needed', 'where needed', 'if needed', 'when needed',
  'as necessary', 'where necessary', 'when appropriate', 'where appropriate',
  'appropriately', 'properly', 'be smart', 'do your best', 'try your best',
  'use common sense', 'use your judgment', 'use good judgment', 'be thorough',
  'industry standard', 'sensible', 'reasonable', 'whenever possible', 'if possible',
  'readable code', 'maintainable code', 'robust'
].map(phrase => ({ phrase, re: new RegExp(`\\b${phrase.replace(/ /g, '\\s+')}\\b`, 'i') }));

function normalize(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Lints one instruction file's content. Pure function (only checks path existence via fs). */
export function lintInstructionFile(
  root: string,
  relPath: string,
  content: string,
  opts: LintOptions = DEFAULT_LINT_OPTIONS
): LintIssue[] {
  const issues: LintIssue[] = [];
  const add = (line: number, rule: string, severity: Severity, message: string) =>
    issues.push({ file: relPath, line, rule, severity, message });

  const tokens = estimateTokens(content);
  if (tokens >= opts.errorTokens) {
    add(1, 'too-long', 'error',
      `File is ~${tokens} tokens (limit ${opts.errorTokens}). It is loaded into context on every request; split or trim it.`);
  } else if (tokens >= opts.warnTokens) {
    add(1, 'too-long', 'warning',
      `File is ~${tokens} tokens (warn at ${opts.warnTokens}). Consider trimming — this cost is paid on every request.`);
  }

  const lines = content.split(/\r?\n/);
  const seen = new Map<string, number>(); // normalized line -> first line number
  const always = new Map<string, number>(); // normalized remainder -> line
  const never = new Map<string, number>();
  let inFence = false;

  lines.forEach((raw, i) => {
    const lineNo = i + 1;
    if (/^\s*(```|~~~)/.test(raw)) {
      inFence = !inFence;
      return;
    }
    if (inFence) {
      return;
    }
    const text = raw.trim();
    if (!text) {
      return;
    }

    // Duplicate lines (ignore short ones such as headings or "---").
    const norm = normalize(text);
    if (norm.length >= 25) {
      const first = seen.get(norm);
      if (first !== undefined) {
        add(lineNo, 'duplicate-line', 'warning', `Duplicate of line ${first}. Remove it to save tokens.`);
      } else {
        seen.set(norm, lineNo);
      }
    }

    // Vague guidance.
    const vagueText = text.replace(/-/g, ' ');
    const vague = VAGUE_PHRASES.find(v => v.re.test(vagueText));
    if (vague) {
      add(lineNo, 'vague-rule', 'info',
        `"${vague.phrase}" is vague and rarely changes agent behaviour. State a concrete, checkable rule instead.`);
    }

    // Always/never contradiction (same remainder after the keyword).
    const m = /^[-*\d.\s]*(always|never)\s+(.{6,})$/i.exec(text);
    if (m) {
      const key = normalize(m[2]);
      const isAlways = m[1].toLowerCase() === 'always';
      const other = (isAlways ? never : always).get(key);
      if (other !== undefined) {
        add(lineNo, 'contradiction', 'error', `Contradicts line ${other} ("always" vs "never" the same thing).`);
      }
      (isAlways ? always : never).set(key, lineNo);
    }

    // Stale paths: backticked tokens containing '/', plus plain-text tokens that look like
    // file paths (contain '/' and end in an extension). Plain-text directories without an
    // extension are skipped on purpose: "client/server" or "and/or" are not paths.
    const candidates = new Set<string>();
    const tickRe = /`([^`\s]+)`/g;
    let pm: RegExpExecArray | null;
    while ((pm = tickRe.exec(text)) !== null) {
      candidates.add(pm[1]);
    }
    const plainRe = /(?:^|[\s(\["'])((?:\.\/)?[\w.@-]+(?:\/[\w.@-]+)+\.[A-Za-z]\w{0,7})(?=[\s)\]"',.;:!?]|$)/g;
    while ((pm = plainRe.exec(text)) !== null) {
      candidates.add(pm[1]);
    }
    for (const tok of candidates) {
      if (!tok.includes('/') || /^(https?:|\/|~|\.\.)/.test(tok) || /[*{}<>$|]/.test(tok)) {
        continue;
      }
      const clean = tok.replace(/^\.\//, '').replace(/[:#]L?\d+(-L?\d+)?$/, '');
      // Resolve against the workspace root and against the instruction file's own folder.
      const exists = fs.existsSync(path.join(root, clean)) ||
        fs.existsSync(path.join(root, path.dirname(relPath), clean));
      if (!exists) {
        add(lineNo, 'stale-path', 'warning', `Path \`${tok}\` does not exist in the workspace.`);
      }
    }
  });

  return issues;
}

export function lintWorkspace(root: string, opts: LintOptions = DEFAULT_LINT_OPTIONS): LintIssue[] {
  const all: LintIssue[] = [];
  for (const rel of findInstructionFiles(root)) {
    try {
      const content = fs.readFileSync(path.join(root, rel), 'utf8');
      all.push(...lintInstructionFile(root, rel, content, opts));
    } catch {
      // unreadable file: skip
    }
  }
  return all;
}
