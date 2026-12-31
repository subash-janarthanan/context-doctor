import * as path from 'path';
import { isInstructionPath } from './lint';

export { isInstructionPath };

export interface PathReference {
  kind: 'path';
  link: boolean;
  value: string;
  target: string;
  start: number;
  end: number;
  line: number;
}

export interface ScriptReference {
  kind: 'script';
  manager: string;
  implicit: boolean;
  value: string;
  start: number;
  end: number;
  line: number;
  directory?: string;
  workspace?: string;
}

export interface ReferenceNotice {
  line: number;
  message: string;
}

export interface References {
  paths: PathReference[];
  scripts: ScriptReference[];
  notices: ReferenceNotice[];
}

export function isProjectFile(file: string): boolean {
  return !file.split('/').some(p => ['node_modules', 'vendor', '.git', 'dist', 'out', 'build'].includes(p));
}

export function pathTarget(value: string): string | undefined {
  const clean = value.replace(/\\/g, '/').replace(/(?:#.*|:\d+(?:-\d+)?)$/, '').replace(/\/$/, '');
  if (!clean || /^(?:[a-z][a-z\d+.-]*:|\/|~|#)/i.test(clean) ||
      /[*?{}<>$|;&=()\n\r]/.test(clean) ||
      /\s/.test(clean) && (clean.indexOf('/') < 0 || clean.search(/\s/) < clean.indexOf('/'))) {
    return undefined;
  }
  return clean;
}

const BUILTINS = new Set([
  'add', 'install', 'i', 'ci', 'exec', 'dlx', 'create', 'init', 'remove', 'uninstall',
  'update', 'upgrade', 'up', 'publish', 'pack', 'audit', 'fund', 'list', 'ls', 'why',
  'info', 'view', 'config', 'cache', 'help', 'version', 'link', 'unlink', 'import',
  'rebuild', 'prune', 'dedupe', 'outdated', 'store', 'setup', 'set', 'dlx'
]);

interface Token { value: string; start: number; end: number }

function tokens(text: string, offset: number): Token[] {
  return Array.from(text.matchAll(/"[^"]*"|'[^']*'|&&|\|\||[;&|]|[^\s`;&|]+/g), m => {
    const quoted = m[0].startsWith('"') || m[0].startsWith("'");
    return {
      value: quoted ? m[0].slice(1, -1) : m[0],
      start: offset + m.index! + (quoted ? 1 : 0),
      end: offset + m.index! + m[0].length - (quoted ? 1 : 0)
    };
  });
}

function scriptReferences(text: string, offset: number, line: number, result: References, workingDirectory?: string): void {
  const parts = tokens(text, offset);
  for (let i = 0; i < parts.length; i++) {
    const manager = parts[i].value;
    if (!['npm', 'pnpm', 'yarn'].includes(manager)) {
      continue;
    }
    let end = i + 1;
    while (end < parts.length && !['&&', '||', ';', '|'].includes(parts[end].value)) {
      end++;
    }
    const args = parts.slice(i + 1, end);
    if (args.length === 0 || args[0].value.startsWith('#')) {
      continue;
    }
    let directory = workingDirectory;
    let workspace: string | undefined;
    let unsupported = /\\\s*$/.test(text);
    // Only an explicit same-line "cd ... &&" changes the statically known working directory.
    const preceding = parts.slice(0, i);
    if (preceding.length >= 3 && preceding[preceding.length - 3].value === 'cd' &&
        preceding[preceding.length - 1].value === '&&') {
      const target = preceding[preceding.length - 2].value;
      unsupported ||= !pathTarget(target);
      directory = path.posix.join(directory ?? '.', target.replace(/\\/g, '/'));
    } else if (preceding.some(p => ['cd', 'pushd', 'popd'].includes(p.value))) {
      unsupported = true;
    }
    const positional: Token[] = [];
    for (let a = 0; a < args.length; a++) {
      const token = args[a];
      if (token.value === '--') {
        break;
      }
      const [flag, inline] = token.value.split(/=(.*)/s);
      if (['--prefix', '--dir', '-C', '--cwd', '--workspace', '-w', '--filter', '-F'].includes(flag)) {
        const value = inline ?? args[++a]?.value;
        if (!value) {
          unsupported = true;
        } else if (['--workspace', '-w', '--filter', '-F'].includes(flag)) {
          unsupported ||= workspace !== undefined || /[*?{}[\]!^]/.test(value) || value.includes('...');
          workspace = value;
        } else {
          unsupported ||= !pathTarget(value);
          directory = path.posix.join(directory ?? '.', value.replace(/\\/g, '/'));
        }
      } else if (token.value.startsWith('-')) {
        if (!['--silent', '-s'].includes(token.value)) {
          unsupported = true;
        }
      } else {
        positional.push(token);
      }
    }
    if (manager === 'yarn' && positional[0]?.value === 'workspace') {
      workspace = positional[1]?.value;
      positional.splice(0, 2);
      unsupported ||= !workspace;
    }
    const command = positional[0];
    if (!command || BUILTINS.has(command.value)) {
      continue;
    }
    const script = command.value === 'run' || command.value === 'run-script' ? positional[1] : command;
    if (!script) {
      continue;
    }
    if (manager === 'npm' && !['run', 'run-script', 'test', 'start', 'stop', 'restart'].includes(command.value)) {
      continue;
    }
    if (unsupported || directory !== undefined && workspace !== undefined || !/^[\w:@./-]+$/.test(script.value) ||
        directory !== undefined && (!pathTarget(directory) || path.posix.isAbsolute(directory))) {
      result.notices.push({ line, message: `Skipped ${manager} command with dynamic or unsupported shell/workspace options.` });
      continue;
    }
    result.scripts.push({
      kind: 'script', manager, implicit: script === command, value: script.value,
      start: script.start, end: script.end, line, directory, workspace
    });
    i = end - 1;
  }
}

/** Extracts explicit references, not arbitrary words in examples or source-code fences. */
export function extractReferences(content: string): References {
  const result: References = { paths: [], scripts: [], notices: [] };
  let offset = 0;
  let fence: { marker: string; length: number; shell: boolean; directory?: string; unknownDirectory?: boolean } | undefined;
  for (const [index, raw] of content.split('\n').entries()) {
    const line = index + 1;
    const marker = /^\s*(`{3,}|~{3,})(.*)$/.exec(raw);
    if (marker) {
      if (!fence) {
        fence = { marker: marker[1][0], length: marker[1].length, shell: /^(?:sh|shell|bash|zsh|powershell|ps1|console|cmd)?\s*$/i.test(marker[2]) };
      } else if (marker[1][0] === fence.marker && marker[1].length >= fence.length && !marker[2].trim()) {
        fence = undefined;
      }
      offset += raw.length + 1;
      continue;
    }
    if (fence) {
      if (fence.shell && !/^\s*#/.test(raw)) {
        if (fence.unknownDirectory && /\b(?:npm|pnpm|yarn)\b/.test(raw)) {
          result.notices.push({ line, message: 'Skipped command after an unsupported working-directory change in this shell block.' });
        } else {
          scriptReferences(raw, offset, line, result, fence.directory);
        }
        const parts = tokens(raw.replace(/^\s*\$\s+/, ''), 0);
        if (parts.some(p => ['cd', 'pushd', 'popd'].includes(p.value))) {
          const target = parts[1]?.value;
          if (!fence.unknownDirectory && parts[0]?.value === 'cd' && target && pathTarget(target) &&
              (parts.length === 2 || parts[2]?.value === '&&') &&
              parts.filter(p => p.value === 'cd').length === 1) {
            fence.directory = path.posix.join(fence.directory ?? '.', target.replace(/\\/g, '/'));
          } else {
            fence.unknownDirectory = true;
          }
        }
      }
      offset += raw.length + 1;
      continue;
    }
    const spans: Array<{ start: number; end: number }> = [];
    const addPath = (value: string, start: number, link = false): void => {
      let target = pathTarget(value);
      if (target !== undefined && link) {
        try {
          target = decodeURIComponent(target);
        } catch {
          result.notices.push({ line, message: `Invalid percent encoding in Markdown path "${value}".` });
          return;
        }
        if (/^(?:\/|~|[a-z][a-z\d+.-]*:)/i.test(target) || target.includes('\0')) {
          return;
        }
      }
      if (target !== undefined && !result.paths.some(p => p.start === start)) {
        result.paths.push({ kind: 'path', link, value, target, start, end: start + value.length, line });
      }
    };
    for (const match of raw.matchAll(/`([^`]+)`/g)) {
      const value = match[1];
      const start = offset + match.index! + 1;
      spans.push({ start: match.index!, end: match.index! + match[0].length });
      if (/(?:^|\s)(?:npm|pnpm|yarn)\s/.test(value)) {
        scriptReferences(value, start, line, result);
      } else {
        addPath(value, start);
      }
    }
    for (const match of raw.matchAll(/\[[^\]]*\]\(([^()\s]+)(?:\s+"[^"]*")?\)/g)) {
      const start = match.index! + match[0].indexOf('](') + 2;
      addPath(match[1], offset + start, true);
      spans.push({ start: match.index!, end: match.index! + match[0].length });
    }
    for (const match of raw.matchAll(/(?:^|[\s("'])((?:\.{1,2}\/)?[\w.@-]+(?:\/[\w.@-]+)+\.[A-Za-z]\w{0,11})(?=[\s)"',.;:!?]|$)/g)) {
      const start = match.index! + match[0].length - match[1].length;
      if (!spans.some(s => start >= s.start && start < s.end)) {
        addPath(match[1], offset + start);
      }
    }
    if (spans.length === 0) {
      scriptReferences(raw, offset, line, result);
    }
    offset += raw.length + 1;
  }
  return result;
}
