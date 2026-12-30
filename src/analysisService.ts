import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { Analysis, buildAnalysis, InstructionFileInfo, loadIgnorePatterns } from './core/analysis';
import { findInstructionFiles, LintIssue, lintInstructionFile } from './core/lint';
import { scanWorkspace, ScanResult } from './core/scanner';
import { estimateTokens } from './core/tokenizer';

const cfg = () => vscode.workspace.getConfiguration('contextDoctor');

/**
 * Single source of truth for scan + lint results. Every view (tree, diagnostics, status bar,
 * dashboard) subscribes to `onDidChange`, so they can never disagree with each other.
 *
 * - Full refresh (token scan + lint): activation, manual refresh, files created/deleted/renamed.
 * - Lint-only refresh (cheap): instruction files edited or saved. Uses the editor's unsaved text.
 */
export class AnalysisService implements vscode.Disposable {
  /** @param findingCap returns the max findings to expose, or undefined for unlimited (Pro / dev). */
  constructor(private readonly findingCap: () => number | undefined = () => undefined) {}

  private readonly emitter = new vscode.EventEmitter<Analysis | undefined>();
  readonly onDidChange = this.emitter.event;

  private scan: ScanResult | undefined;
  private issues: LintIssue[] = [];
  private instructionFiles: InstructionFileInfo[] = [];
  private current: Analysis | undefined;
  private busy = false;
  private runId = 0;
  private lintTimer: NodeJS.Timeout | undefined;
  private scanTimer: NodeJS.Timeout | undefined;

  get analysis(): Analysis | undefined {
    return this.current;
  }

  get scanning(): boolean {
    return this.busy;
  }

  get root(): string | undefined {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  }

  /** Full token scan + lint. Safe to call repeatedly: a newer call supersedes an older one. */
  async refreshAll(): Promise<Analysis | undefined> {
    const root = this.root;
    if (!root) {
      this.scan = undefined;
      this.current = undefined;
      this.emitter.fire(undefined);
      return undefined;
    }
    const id = ++this.runId;
    this.busy = true;
    this.emitter.fire(this.current);
    // Yield so the "Scanning…" state paints before the synchronous directory walk begins.
    await new Promise(r => setTimeout(r, 10));
    if (id !== this.runId) {
      return this.current;
    }
    try {
      this.scan = scanWorkspace(root, { maxFiles: cfg().get<number>('maxFiles', 20000) });
      this.runLint(root);
    } finally {
      if (id === this.runId) {
        this.busy = false;
      }
    }
    this.rebuild(root);
    return this.current;
  }

  /** Re-lints instruction files only (no directory walk). No-op until the first full scan exists. */
  refreshLint(): void {
    const root = this.root;
    if (!root || !this.scan) {
      return;
    }
    this.runLint(root);
    this.rebuild(root);
  }

  /** Debounced lint-only refresh, for typing in an instruction file. */
  scheduleLint(delayMs = 500): void {
    if (this.lintTimer) {
      clearTimeout(this.lintTimer);
    }
    this.lintTimer = setTimeout(() => this.refreshLint(), delayMs);
  }

  /** Debounced full refresh, for files being created/deleted/renamed. */
  scheduleFull(delayMs = 4000): void {
    if (this.scanTimer) {
      clearTimeout(this.scanTimer);
    }
    this.scanTimer = setTimeout(() => void this.refreshAll(), delayMs);
  }

  /** True when `uri` is one of the AI instruction files under the workspace root. */
  isInstructionFile(uri: vscode.Uri): boolean {
    const root = this.root;
    if (!root || uri.scheme !== 'file') {
      return false;
    }
    const rel = path.relative(root, uri.fsPath).split(path.sep).join('/');
    return findInstructionFiles(root).includes(rel);
  }

  private runLint(root: string): void {
    const opts = {
      warnTokens: cfg().get<number>('instructionFileWarnTokens', 2000),
      errorTokens: cfg().get<number>('instructionFileErrorTokens', 5000)
    };
    const issues: LintIssue[] = [];
    const infos: InstructionFileInfo[] = [];
    for (const rel of findInstructionFiles(root)) {
      const content = this.readContent(root, rel);
      if (content === undefined) {
        continue;
      }
      infos.push({ relPath: rel, tokens: estimateTokens(content) });
      issues.push(...lintInstructionFile(root, rel, content, opts));
    }
    this.issues = issues;
    this.instructionFiles = infos;
  }

  /** Prefers the editor's (possibly unsaved) text so findings follow what the user is typing. */
  private readContent(root: string, rel: string): string | undefined {
    const abs = path.join(root, rel);
    const open = vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && d.uri.fsPath === abs);
    if (open) {
      return open.getText();
    }
    try {
      return fs.readFileSync(abs, 'utf8');
    } catch {
      return undefined; // deleted or unreadable between discovery and read
    }
  }

  private rebuild(root: string): void {
    if (!this.scan) {
      return;
    }
    this.current = buildAnalysis(root, this.scan, this.issues, this.instructionFiles, loadIgnorePatterns(root), this.findingCap());
    this.emitter.fire(this.current);
  }

  dispose(): void {
    clearTimeout(this.lintTimer);
    clearTimeout(this.scanTimer);
    this.emitter.dispose();
  }
}
