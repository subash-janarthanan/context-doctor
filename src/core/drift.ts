import { createHash } from 'crypto';
import * as path from 'path';
import { extractReferences, isInstructionPath, isProjectFile, PathReference, ScriptReference } from './driftReferences';
import { findRenames, git, GitSnapshot, repositoryPath, resolveCommit } from './gitSnapshot';

const CONFIG = '.context-doctor.json';

export interface DriftSuggestion {
  replacement: string;
  reason: string;
  start: number;
  end: number;
}

export interface DriftFinding {
  id: string;
  file: string;
  line: number;
  rule: 'missing-path' | 'missing-script';
  reference: string;
  target: string;
  message: string;
  suggestion?: DriftSuggestion;
}

export interface DriftException {
  id: string;
  reason: string;
  owner: string;
  expires: string;
}

export interface DriftNotice {
  file: string;
  line: number;
  message: string;
}

export interface DriftReport {
  version: 1;
  base: string;
  mergeBase: string;
  head: string;
  instructionFiles: number;
  existingFindings: number;
  findings: DriftFinding[];
  suppressed: Array<{ finding: DriftFinding; exception: DriftException }>;
  notices: DriftNotice[];
  exceptionWarnings: string[];
  exceptionsChanged: boolean;
}

interface Manifest {
  name?: string;
  scripts: Record<string, string>;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`Invalid JSON in ${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function exceptions(snapshot: GitSnapshot): DriftException[] {
  const text = snapshot.read(CONFIG);
  if (text === undefined) {
    return [];
  }
  const value = parseJson(text, `${CONFIG} at ${snapshot.commit}`);
  if (!object(value) || value.version !== 1 || !Array.isArray(value.exceptions) ||
      Object.keys(value).some(k => !['version', 'exceptions'].includes(k))) {
    throw new Error(`${CONFIG} must contain only "version": 1 and an "exceptions" array.`);
  }
  const ids = new Set<string>();
  return value.exceptions.map((entry: unknown) => {
    if (!object(entry) || Object.keys(entry).some(k => !['id', 'reason', 'owner', 'expires'].includes(k)) ||
        typeof entry.id !== 'string' || !/^[a-f0-9]{24}$/.test(entry.id) ||
        typeof entry.reason !== 'string' || !entry.reason.trim() ||
        typeof entry.owner !== 'string' || !entry.owner.trim() ||
        typeof entry.expires !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(entry.expires)) {
      throw new Error(`Each ${CONFIG} exception requires a finding id, non-empty reason and owner, and expires (YYYY-MM-DD).`);
    }
    const date = new Date(`${entry.expires}T00:00:00Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== entry.expires) {
      throw new Error(`Invalid exception expiry date: ${entry.expires}`);
    }
    if (ids.has(entry.id)) {
      throw new Error(`Duplicate exception id: ${entry.id}`);
    }
    ids.add(entry.id);
    return { id: entry.id, reason: entry.reason.trim(), owner: entry.owner.trim(), expires: entry.expires };
  });
}

class Packages {
  private readonly cache = new Map<string, Manifest | undefined>();
  constructor(readonly snapshot: GitSnapshot) {}

  read(file: string): Manifest | undefined {
    if (this.cache.has(file)) {
      return this.cache.get(file);
    }
    const text = this.snapshot.read(file);
    if (text === undefined) {
      this.cache.set(file, undefined);
      return undefined;
    }
    const value = parseJson(text, `${file} at ${this.snapshot.commit}`);
    if (!object(value) || value.name !== undefined && typeof value.name !== 'string' ||
        value.scripts !== undefined && (!object(value.scripts) || Object.values(value.scripts).some(v => typeof v !== 'string'))) {
      throw new Error(`Invalid package manifest ${file}: expected an object with optional name and string-valued scripts.`);
    }
    const scripts: Record<string, string> = Object.create(null);
    if (object(value.scripts)) {
      for (const [name, body] of Object.entries(value.scripts)) {
        if (typeof body === 'string') {
          scripts[name] = body;
        }
      }
    }
    const manifest = { name: typeof value.name === 'string' ? value.name : undefined, scripts };
    this.cache.set(file, manifest);
    return manifest;
  }

  workspace(selector: string): string[] {
    return [...this.snapshot.files.keys()]
      .filter(f => path.posix.basename(f) === 'package.json' && isProjectFile(f))
      .filter(f => this.read(f)?.name === selector ||
        path.posix.dirname(f) === selector.replace(/^\.\//, '').replace(/\/$/, ''));
  }
}

function fingerprint(file: string, rule: string, reference: string, scope = ''): string {
  return createHash('sha256').update(JSON.stringify([file, rule, reference, scope])).digest('hex').slice(0, 24);
}

function pathCandidates(file: string, target: string): string[] {
  const dirs = target.startsWith('.') ? [path.posix.dirname(file)] : ['.', path.posix.dirname(file)];
  return [...new Set(dirs.map(dir => repositoryPath(dir, target)).filter((p): p is string => p !== undefined))];
}

function movedPath(old: string, base: GitSnapshot, renames: Map<string, string>): string | undefined {
  const direct = renames.get(old);
  if (direct) {
    return direct;
  }
  const children = [...base.files.keys()].filter(f => f.startsWith(`${old}/`));
  const destinations = new Set<string>();
  for (const child of children) {
    const renamed = renames.get(child);
    const suffix = child.slice(old.length);
    if (!renamed?.endsWith(suffix)) {
      return undefined;
    }
    destinations.add(renamed.slice(0, -suffix.length));
  }
  return destinations.size === 1 ? [...destinations][0] : undefined;
}

function pathReplacement(file: string, ref: PathReference, old: string, destination: string): string {
  const relative = old === repositoryPath(path.posix.dirname(file), ref.target) &&
    (ref.target.startsWith('.') || old !== repositoryPath('.', ref.target));
  let replacement = relative ? path.posix.relative(path.posix.dirname(file), destination) : destination;
  if (ref.target.startsWith('./') && !replacement.startsWith('.')) {
    replacement = `./${replacement}`;
  }
  const suffix = ref.value.match(/(?:#.*|:\d+(?:-\d+)?)$/)?.[0] ?? '';
  if (ref.value.slice(0, ref.value.length - suffix.length).endsWith('/')) {
    replacement += '/';
  }
  if (ref.value.includes('\\') && !ref.value.includes('/')) {
    replacement = replacement.replace(/\//g, '\\');
  }
  if (ref.link) {
    replacement = replacement.split('/').map(encodeURIComponent).join('/');
  }
  return replacement + suffix;
}

function scriptScope(
  file: string, ref: ScriptReference, current: Packages, other: Packages
): { manifest?: string; notice?: string } {
  if (ref.workspace) {
    const currentMatches = current.workspace(ref.workspace);
    const matches = currentMatches.length ? currentMatches : other.workspace(ref.workspace);
    return matches.length === 1 ? { manifest: matches[0] } :
      { notice: `Cannot uniquely resolve workspace "${ref.workspace}"; use an exact package name or directory.` };
  }
  let directory = path.posix.dirname(file);
  while (directory !== '.' && !current.snapshot.files.has(`${directory}/package.json`) &&
         !other.snapshot.files.has(`${directory}/package.json`)) {
    directory = path.posix.dirname(directory);
  }
  if (ref.directory) {
    const resolved = repositoryPath(directory, ref.directory.replace(/\\/g, '/'));
    if (resolved === undefined) {
      return { notice: 'Command working directory escapes the repository; it cannot be analyzed.' };
    }
    directory = resolved;
  }
  const manifest = path.posix.join(directory, 'package.json');
  if (!current.snapshot.files.has(manifest) && !other.snapshot.files.has(manifest)) {
    return { notice: `Cannot resolve a tracked package.json for "${ref.value}" (expected ${manifest}).` };
  }
  return { manifest };
}

function analyze(
  snapshot: GitSnapshot, other: GitSnapshot, renames: Map<string, string>, withSuggestions: boolean
): { findings: DriftFinding[]; notices: DriftNotice[]; count: number } {
  const findings: DriftFinding[] = [];
  const notices: DriftNotice[] = [];
  const packages = new Packages(snapshot);
  const oldPackages = new Packages(other);
  const files = [...snapshot.files.keys()].filter(f => isProjectFile(f) && isInstructionPath(f)).sort();
  for (const file of files) {
    const identityFile = withSuggestions ? file : renames.get(file) ?? file;
    const content = snapshot.read(file)!;
    const refs = extractReferences(content);
    notices.push(...refs.notices.map(n => ({ file, ...n })));
    for (const ref of refs.paths) {
      const candidates = pathCandidates(file, ref.target);
      if (candidates.length === 0 || candidates.some(c => snapshot.exists(c))) {
        continue;
      }
      const previous = candidates.filter(c => other.exists(c));
      const looksLikePath = ref.target.includes('/') || /^[\w.-]+\.[A-Za-z]\w{0,11}$/.test(ref.target);
      if (!previous.length && !looksLikePath) {
        continue;
      }
      const target = previous[0] ?? candidates[0];
      const finding: DriftFinding = {
        id: fingerprint(identityFile, 'missing-path', ref.target), file, line: ref.line, rule: 'missing-path',
        reference: ref.value, target, message: `Referenced path "${ref.value}" does not exist in the head snapshot.`
      };
      if (withSuggestions && previous.length === 1) {
        const destination = movedPath(target, other, renames);
        if (destination && snapshot.exists(destination)) {
          finding.suggestion = {
            replacement: pathReplacement(file, ref, target, destination),
            reason: `Git rename evidence: ${target} -> ${destination}.`, start: ref.start, end: ref.end
          };
        }
      }
      findings.push(finding);
    }
    for (const ref of refs.scripts) {
      const scope = scriptScope(file, ref, packages, oldPackages);
      if (!scope.manifest) {
        notices.push({ file, line: ref.line, message: scope.notice! });
        continue;
      }
      const manifest = packages.read(scope.manifest);
      if (manifest?.scripts[ref.value] !== undefined) {
        continue;
      }
      if (manifest && ref.manager === 'npm' && ref.implicit &&
          (['stop', 'restart'].includes(ref.value) || ref.value === 'start' &&
            snapshot.exists(path.posix.join(path.posix.dirname(scope.manifest), 'server.js')))) {
        continue;
      }
      const finding: DriftFinding = {
        id: fingerprint(identityFile, 'missing-script', ref.value,
          withSuggestions ? scope.manifest : renames.get(scope.manifest) ?? scope.manifest),
        file, line: ref.line, rule: 'missing-script', reference: ref.value, target: scope.manifest,
        message: manifest ? `Script "${ref.value}" is missing from ${scope.manifest}.` :
          `Package manifest ${scope.manifest} for script "${ref.value}" was removed.`
      };
      const previous = oldPackages.read(scope.manifest);
      const body = previous?.scripts[ref.value];
      if (withSuggestions && body?.trim() && manifest) {
        const replacements = Object.keys(manifest.scripts).filter(name =>
          previous?.scripts[name] === undefined && manifest.scripts[name] === body);
        if (replacements.length === 1) {
          const name = replacements[0];
          if (/^[\w:@./-]+$/.test(name)) {
            // Explicit "run" avoids accidentally invoking a package-manager builtin after a rename.
            const replacement = ref.implicit ? `run ${name}` : name;
            finding.suggestion = {
              replacement, reason: 'Exactly one newly added script has the same command body.',
              start: ref.start, end: ref.end
            };
          }
        }
      }
      findings.push(finding);
    }
  }
  return { findings, notices, count: files.length };
}

export interface DriftResult {
  report: DriftReport;
  headSnapshot: GitSnapshot;
}

export function checkDrift(root: string, baseRef: string, headRef = 'HEAD', now = new Date()): DriftResult {
  const repository = git(root, ['rev-parse', '--show-toplevel']).trim();
  const base = resolveCommit(repository, baseRef);
  const head = resolveCommit(repository, headRef);
  const mergeBases = git(repository, ['merge-base', '--all', base, head]).trim().split(/\r?\n/);
  if (mergeBases.length !== 1 || !mergeBases[0]) {
    throw new Error('A unique merge base is required; fetch full history or resolve the ambiguous ancestry.');
  }
  const mergeBase = mergeBases[0];
  const baseline = new GitSnapshot(repository, mergeBase);
  const current = new GitSnapshot(repository, head);
  const baseSnapshot = base === mergeBase ? baseline : new GitSnapshot(repository, base);
  const approved = exceptions(baseSnapshot);
  exceptions(current);
  const renames = findRenames(repository, mergeBase, head);
  const previous = analyze(baseline, current, renames, false);
  const existingIds = new Set(previous.findings.map(f => f.id));
  const analyzed = analyze(current, baseline, renames, true);
  const today = now.toISOString().slice(0, 10);
  const validExceptions = new Map(approved.filter(e => e.expires >= today).map(e => [e.id, e]));
  const expiredIds = new Set(approved.filter(e => e.expires < today).map(e => e.id));
  const report: DriftReport = {
    version: 1, base, mergeBase, head, instructionFiles: analyzed.count,
    existingFindings: 0, findings: [], suppressed: [], notices: analyzed.notices,
    exceptionWarnings: approved.filter(e => e.expires < today).map(e => `Exception ${e.id} expired on ${e.expires} (${e.owner}).`),
    exceptionsChanged: baseSnapshot.read(CONFIG) !== current.read(CONFIG)
  };
  const seen = new Set<string>();
  for (const finding of analyzed.findings) {
    const key = `${finding.id}:${finding.line}:${finding.suggestion?.start ?? ''}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const exception = validExceptions.get(finding.id);
    if (!exception && existingIds.has(finding.id) && !expiredIds.has(finding.id)) {
      report.existingFindings++;
      continue;
    }
    if (exception) {
      report.suppressed.push({ finding, exception });
    } else {
      report.findings.push(finding);
    }
  }
  return { report, headSnapshot: current };
}
