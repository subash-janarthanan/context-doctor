import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { AnalysisService } from './analysisService';
import { Analysis, appendIgnoreEntry, FREE_FINDING_CAP, IGNORE_FILES } from './core/analysis';
import { renderIgnoreFile } from './core/ignore';
import { estimateTokens, formatTokens } from './core/tokenizer';
import { LintIssue } from './core/lint';
import { Dashboard } from './dashboard';
import { LicenseGate } from './licenseGate';
import { DIAGNOSTIC_SOURCE, LintFixProvider } from './quickFixes';
import { HeatmapProvider } from './treeProvider';

const cfg = () => vscode.workspace.getConfiguration('contextDoctor');

const SEVERITY: Record<LintIssue['severity'], vscode.DiagnosticSeverity> = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  info: vscode.DiagnosticSeverity.Information
};

/** Instruction files and ignore files: changes here re-run the (cheap) lint. */
const WATCH_GLOB =
  '{CLAUDE.md,AGENTS.md,GEMINI.md,.cursorrules,.windsurfrules,.github/copilot-instructions.md,.cursor/rules/*,.claudeignore,.cursorignore,.aiignore}';

export async function activate(ctx: vscode.ExtensionContext): Promise<void> {
  const gate = new LicenseGate(ctx);
  await gate.init();

  // Free tier: capped lint findings. Pro: unlimited. Development mode (F5 / Extension Development
  // Host) is unlimited too. This uses VS Code's own mode flag, not a setting, so an installed
  // build has no switch that bypasses the license.
  const devMode = ctx.extensionMode === vscode.ExtensionMode.Development;
  const service = new AnalysisService(() => (devMode || gate.isPro ? undefined : FREE_FINDING_CAP));
  const provider = new HeatmapProvider(service, () => cfg().get<number>('topN', 20));
  const dashboard = new Dashboard(service);
  const diagnostics = vscode.languages.createDiagnosticCollection('contextDoctor');
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  status.command = 'contextDoctor.openDashboard';

  const publish = (a: Analysis | undefined): void => {
    diagnostics.clear();
    if (!a) {
      status.hide();
      return;
    }
    const byFile = new Map<string, vscode.Diagnostic[]>();
    for (const i of a.issues) {
      const line = Math.max(0, i.line - 1);
      const d = new vscode.Diagnostic(new vscode.Range(line, 0, line, 1000), i.message, SEVERITY[i.severity]);
      d.source = DIAGNOSTIC_SOURCE;
      d.code = i.rule;
      const list = byFile.get(i.file) ?? [];
      list.push(d);
      byFile.set(i.file, list);
    }
    for (const [rel, list] of byFile) {
      diagnostics.set(vscode.Uri.file(path.join(a.root, rel)), list);
    }

    const s = a.summary;
    const parts = [`$(pulse) ${formatTokens(a.alwaysLoadedTokens)} always-loaded`];
    if (s.errors) {
      parts.push(`$(error) ${s.errors}`);
    }
    if (s.warnings) {
      parts.push(`$(warning) ${s.warnings}`);
    }
    status.text = parts.join('  ');
    status.tooltip = `Context Doctor: ~${formatTokens(a.alwaysLoadedTokens)} tokens (estimate) of AI instruction files are loaded on every request. Click to open the dashboard.`;
    status.show();
  };

  const autoLint = () => cfg().get<boolean>('autoLint', true);

  ctx.subscriptions.push(
    service, provider, dashboard, diagnostics, status,
    service.onDidChange(publish),
    gate.onDidChange(() => service.refreshLint()),
    vscode.window.registerTreeDataProvider('contextDoctor.heatmap', provider),
    vscode.languages.registerCodeActionsProvider({ scheme: 'file' }, new LintFixProvider(), {
      providedCodeActionKinds: LintFixProvider.kinds
    }),

    // Auto-lint: follows typing/saving in instruction files, and file-system changes made elsewhere.
    vscode.workspace.onDidChangeTextDocument(e => {
      if (autoLint() && e.contentChanges.length > 0 && service.isInstructionFile(e.document.uri)) {
        service.scheduleLint();
      }
    }),
    vscode.workspace.onDidSaveTextDocument(doc => {
      if (autoLint() && service.isInstructionFile(doc.uri)) {
        service.scheduleLint(100);
      }
    }),
    vscode.workspace.onDidCreateFiles(() => service.scheduleFull()),
    vscode.workspace.onDidDeleteFiles(() => service.scheduleFull()),
    vscode.workspace.onDidRenameFiles(() => service.scheduleFull()),
    vscode.workspace.onDidChangeWorkspaceFolders(() => void service.refreshAll()),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('contextDoctor')) {
        service.scheduleLint(200);
      }
    }),

    vscode.commands.registerCommand('contextDoctor.refresh', () => service.refreshAll()),
    vscode.commands.registerCommand('contextDoctor.openDashboard', () => dashboard.show()),

    vscode.commands.registerCommand('contextDoctor.lint', async () => {
      if (!service.root) {
        void vscode.window.showWarningMessage('Open a folder first.');
        return;
      }
      const a = service.analysis ? (service.refreshLint(), service.analysis) : await service.refreshAll();
      if (!a) {
        return;
      }
      void vscode.window.showInformationMessage(
        a.instructionFiles.length === 0
          ? 'Context Doctor: no AI instruction files found (CLAUDE.md, AGENTS.md, .cursorrules, ...).'
          : a.summary.total === 0
            ? 'Context Doctor: no issues found in AI instruction files.'
            : `Context Doctor: ${a.summary.total} issue(s) found${a.hiddenIssues ? `; showing ${a.issues.length}, ${a.hiddenIssues} more with Pro` : ''}. See the Problems panel.`
      );
      if (a.issues.length > 0) {
        void vscode.commands.executeCommand('workbench.actions.view.problems');
      }
    }),

    // Open a workspace-relative file at a line (used by tree items and dashboard links).
    vscode.commands.registerCommand('contextDoctor.revealIssue', async (file: unknown, line: unknown) => {
      const root = service.root;
      if (!root || typeof file !== 'string') {
        return;
      }
      const abs = path.resolve(root, file);
      if (abs !== root && !abs.startsWith(root + path.sep)) {
        return; // never open anything outside the workspace
      }
      const n = Math.max(0, (typeof line === 'number' ? line : 1) - 1);
      const pos = new vscode.Position(n, 0);
      await vscode.window.showTextDocument(vscode.Uri.file(abs), { selection: new vscode.Range(pos, pos) });
    }),

    vscode.commands.registerCommand('contextDoctor.generateIgnore', async () => {
      if (!(await gate.requirePro('Ignore-file generation'))) {
        return;
      }
      const root = service.root;
      if (!root) {
        return;
      }
      const a = service.analysis ?? (await service.refreshAll());
      if (!a) {
        return;
      }
      if (a.suggestions.length === 0) {
        void vscode.window.showInformationMessage('Nothing obvious to ignore — nice and lean.');
        return;
      }
      const target = await vscode.window.showQuickPick(IGNORE_FILES, { title: 'Write suggestions to which ignore file?' });
      if (!target) {
        return;
      }
      const targetPath = path.join(root, target);
      if (fs.existsSync(targetPath)) {
        const ok = await vscode.window.showWarningMessage(
          `${target} already exists. Overwrite it? (Use the per-file Ignore button to append instead.)`, { modal: true }, 'Overwrite'
        );
        if (ok !== 'Overwrite') {
          return;
        }
      }
      fs.writeFileSync(targetPath, renderIgnoreFile(a.suggestions), 'utf8');
      void vscode.window.showInformationMessage(`Wrote ${target}: could save ~${formatTokens(a.potentialSavings)} tokens (estimate).`);
      void vscode.window.showTextDocument(vscode.Uri.file(targetPath));
      service.refreshLint(); // re-reads ignore patterns; no new directory walk needed
    }),

    // Appends one entry to an ignore file; never rewrites existing lines.
    vscode.commands.registerCommand('contextDoctor.ignoreFile', async (arg: unknown) => {
      const rel = typeof arg === 'string' ? arg : (arg as { relPath?: unknown } | undefined)?.relPath;
      const root = service.root;
      const a = service.analysis;
      if (!root || !a || typeof rel !== 'string' || !a.files.some(f => f.relPath === rel)) {
        return;
      }
      if (!(await gate.requirePro('Ignore-file generation'))) {
        return;
      }
      const target = IGNORE_FILES.find(n => fs.existsSync(path.join(root, n)))
        ?? await vscode.window.showQuickPick(IGNORE_FILES, { title: `Add ${rel} to which ignore file?` });
      if (!target) {
        return;
      }
      const targetPath = path.join(root, target);
      const existing = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : '';
      const next = appendIgnoreEntry(existing, `/${rel}`);
      if (next === undefined) {
        void vscode.window.showInformationMessage(`${rel} is already listed in ${target}.`);
        return;
      }
      fs.writeFileSync(targetPath, next, 'utf8');
      void vscode.window.showInformationMessage(`Added /${rel} to ${target}.`);
      service.refreshLint();
    }),

    vscode.commands.registerCommand('contextDoctor.copyContextPack', async () => {
      const a = service.analysis ?? (await service.refreshAll());
      if (!a) {
        void vscode.window.showWarningMessage('Open a folder first.');
        return;
      }
      const picks = await vscode.window.showQuickPick(
        a.files.slice(0, 200).map(f => ({ label: f.relPath, description: `~${formatTokens(f.tokens)} tokens`, file: f })),
        { canPickMany: true, title: 'Select files for the context pack', placeHolder: 'Largest files first' }
      );
      if (!picks || picks.length === 0) {
        return;
      }
      const parts = picks.map(p => {
        const body = fs.readFileSync(p.file.absPath, 'utf8');
        return `### ${p.file.relPath}\n\`\`\`\n${body}\n\`\`\``;
      });
      const pack = parts.join('\n\n');
      await vscode.env.clipboard.writeText(pack);
      void vscode.window.showInformationMessage(
        `Copied ${picks.length} file(s), ~${formatTokens(estimateTokens(pack))} tokens (estimate).`
      );
    }),

    vscode.commands.registerCommand('contextDoctor.activateLicense', () => gate.activate())
  );

  // File-system watcher for instruction/ignore files edited outside VS Code (git checkout, other tools).
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (folder) {
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, WATCH_GLOB));
    ctx.subscriptions.push(
      watcher,
      watcher.onDidChange(() => autoLint() && service.scheduleLint()),
      watcher.onDidCreate(() => autoLint() && service.scheduleLint()),
      watcher.onDidDelete(() => autoLint() && service.scheduleLint())
    );
  }

  void service.refreshAll();
}

export function deactivate(): void {
  // nothing to clean up; subscriptions are disposed by VS Code
}
