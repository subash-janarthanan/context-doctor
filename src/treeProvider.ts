import * as path from 'path';
import * as vscode from 'vscode';
import { AnalysisService } from './analysisService';
import { Analysis, Health } from './core/analysis';
import { LintIssue } from './core/lint';
import { aggregateByTopFolder } from './core/scanner';
import { formatTokens } from './core/tokenizer';

const SEVERITY_ICON: Record<LintIssue['severity'], vscode.ThemeIcon> = {
  error: new vscode.ThemeIcon('error', new vscode.ThemeColor('problemsErrorIcon.foreground')),
  warning: new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground')),
  info: new vscode.ThemeIcon('info', new vscode.ThemeColor('problemsInfoIcon.foreground'))
};

const OK_ICON = new vscode.ThemeIcon('pass', new vscode.ThemeColor('testing.iconPassed'));

const WORST_ICON: Record<Health, vscode.ThemeIcon> = {
  error: SEVERITY_ICON.error,
  warning: SEVERITY_ICON.warning,
  info: SEVERITY_ICON.info,
  ok: OK_ICON
};

/** A tree node. `children` is set on groups; `relPath` on file nodes (used by the Ignore button). */
class Node extends vscode.TreeItem {
  children?: Node[];
  relPath?: string;
}

function group(label: string, children: Node[], expanded: boolean): Node {
  const n = new Node(label, expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
  n.children = children;
  return n;
}

function leaf(label: string, description?: string, icon?: vscode.ThemeIcon): Node {
  const n = new Node(label, vscode.TreeItemCollapsibleState.None);
  n.description = description;
  n.iconPath = icon;
  return n;
}

/**
 * Sidebar view. Top to bottom: overall health, the always-loaded instruction files (with their
 * findings nested underneath), the biggest files that are not yet ignored, and potential savings.
 */
export class HeatmapProvider implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly sub: vscode.Disposable;

  constructor(private readonly service: AnalysisService, private readonly topN: () => number) {
    this.sub = service.onDidChange(() => this.emitter.fire());
  }

  getTreeItem(el: Node): vscode.TreeItem {
    return el;
  }

  getChildren(el?: Node): Node[] {
    if (el) {
      return el.children ?? [];
    }
    const a = this.service.analysis;
    if (!a) {
      return [leaf(this.service.scanning ? 'Scanning…' : this.service.root ? 'Click refresh to scan.' : 'Open a folder to begin.')];
    }
    return [
      this.health(a),
      this.instructionGroup(a),
      this.hogsGroup(a),
      ...this.savings(a),
      this.foldersGroup(a)
    ];
  }

  private health(a: Analysis): Node {
    const s = a.summary;
    const text = this.service.scanning
      ? 'Scanning…'
      : s.total === 0
        ? 'Healthy: no instruction-file issues'
        : `${s.errors} error${s.errors === 1 ? '' : 's'} · ${s.warnings} warning${s.warnings === 1 ? '' : 's'} · ${s.infos} hint${s.infos === 1 ? '' : 's'}`;
    const n = leaf(text, a.hiddenIssues > 0 ? `+${a.hiddenIssues} locked` : undefined, this.service.scanning ? new vscode.ThemeIcon('sync~spin') : WORST_ICON[s.worst]);
    n.tooltip = `~${formatTokens(a.scan.totalTokens)} tokens (estimate) across ${a.scan.files.length} files. Click to open the dashboard.`;
    n.command = { command: 'contextDoctor.openDashboard', title: 'Open dashboard' };
    return n;
  }

  private instructionGroup(a: Analysis): Node {
    if (a.instructionFiles.length === 0) {
      const n = leaf('No AI instruction files found', undefined, new vscode.ThemeIcon('circle-slash'));
      n.tooltip = 'Looked for CLAUDE.md, AGENTS.md, GEMINI.md, .cursorrules, .windsurfrules, .github/copilot-instructions.md and .cursor/rules/*.';
      return n;
    }
    const files = a.instructionFiles.map(f => {
      const issues = a.issues.filter(i => i.file === f.relPath).sort((x, y) => x.line - y.line);
      const worst: Health = issues.some(i => i.severity === 'error') ? 'error'
        : issues.some(i => i.severity === 'warning') ? 'warning'
          : issues.length > 0 ? 'info' : 'ok';
      const n = new Node(f.relPath, issues.length > 0 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
      n.description = `~${formatTokens(f.tokens)}`;
      n.iconPath = WORST_ICON[worst];
      n.relPath = f.relPath;
      n.command = { command: 'contextDoctor.revealIssue', title: 'Open', arguments: [f.relPath, 1] };
      n.children = issues.map(i => {
        const c = leaf(i.message, `L${i.line} · ${i.rule}`, SEVERITY_ICON[i.severity]);
        c.tooltip = `${i.rule} (${i.severity}) — ${i.file}:${i.line}\n${i.message}`;
        c.command = { command: 'contextDoctor.revealIssue', title: 'Go to issue', arguments: [i.file, i.line] };
        return c;
      });
      return n;
    });
    if (a.hiddenIssues > 0) {
      const lock = leaf(`${a.hiddenIssues} more finding${a.hiddenIssues === 1 ? '' : 's'} hidden`, 'unlock with Pro', new vscode.ThemeIcon('lock'));
      lock.tooltip = 'The free tier shows the most severe findings only. Activate a Pro license to see all of them.';
      lock.command = { command: 'contextDoctor.activateLicense', title: 'Activate Pro' };
      files.push(lock);
    }
    const g = group(`Always-loaded context · ~${formatTokens(a.alwaysLoadedTokens)} tokens/request`, files, true);
    g.tooltip = 'Instruction files are read by AI agents on (nearly) every request, so their size is paid repeatedly. Estimate: tools differ in which files they load.';
    return g;
  }

  private hogsGroup(a: Analysis): Node {
    const items = a.files.slice(0, this.topN()).map(f => {
      const n = leaf(f.relPath, `~${formatTokens(f.tokens)}`, new vscode.ThemeIcon('file'));
      n.relPath = f.relPath;
      n.contextValue = 'hog'; // shows the inline "Ignore" button (see package.json menus)
      n.command = { command: 'vscode.open', title: 'Open', arguments: [vscode.Uri.file(path.join(a.root, f.relPath))] };
      return n;
    });
    const suffix = a.ignoredCount > 0 ? ` · ${a.ignoredCount} already ignored` : '';
    return group(`Biggest files${suffix}`, items, true);
  }

  private savings(a: Analysis): Node[] {
    if (a.suggestions.length === 0) {
      return [];
    }
    const n = leaf(`Could save ~${formatTokens(a.potentialSavings)} tokens`, 'generate ignore file', new vscode.ThemeIcon('lightbulb'));
    n.tooltip = a.suggestions.slice(0, 8).map(s => `${s.pattern} — ${s.reason} (~${formatTokens(s.tokensSaved)})`).join('\n');
    n.command = { command: 'contextDoctor.generateIgnore', title: 'Generate ignore file' };
    return [n];
  }

  private foldersGroup(a: Analysis): Node {
    const folders = aggregateByTopFolder(a.files).slice(0, 15).map(f =>
      leaf(f.folder, `~${formatTokens(f.tokens)} · ${f.count} files`, new vscode.ThemeIcon('folder')));
    const g = group('By top-level folder', folders, false);
    if (a.scan.truncated) {
      g.tooltip = 'Scan hit the contextDoctor.maxFiles cap; numbers are partial.';
    } else if (a.scan.skippedDirs.length > 0) {
      g.tooltip = `Not counted (default skip list): ${a.scan.skippedDirs.join(', ')}`;
    }
    return g;
  }

  dispose(): void {
    this.sub.dispose();
    this.emitter.dispose();
  }
}
