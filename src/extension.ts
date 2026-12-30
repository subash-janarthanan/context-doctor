import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { renderIgnoreFile, suggestIgnore } from './core/ignore';
import { LintIssue, lintWorkspace } from './core/lint';
import { scanWorkspace, ScanResult } from './core/scanner';
import { estimateTokens, formatTokens } from './core/tokenizer';
import { LicenseGate } from './licenseGate';
import { HeatmapProvider } from './treeProvider';

const cfg = () => vscode.workspace.getConfiguration('contextDoctor');

function workspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

const SEVERITY: Record<LintIssue['severity'], vscode.DiagnosticSeverity> = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  info: vscode.DiagnosticSeverity.Information
};

export async function activate(ctx: vscode.ExtensionContext): Promise<void> {
  const gate = new LicenseGate(ctx);
  await gate.init();

  const provider = new HeatmapProvider(() => cfg().get<number>('topN', 20));
  const diagnostics = vscode.languages.createDiagnosticCollection('contextDoctor');
  let lastScan: ScanResult | undefined;

  const refresh = async (): Promise<ScanResult | undefined> => {
    const root = workspaceRoot();
    if (!root) {
      provider.setResult(undefined);
      return undefined;
    }
    provider.setScanning();
    // Yield so the "Scanning…" state paints before the synchronous walk begins.
    await new Promise(r => setTimeout(r, 10));
    lastScan = scanWorkspace(root, { maxFiles: cfg().get<number>('maxFiles', 20000) });
    provider.setResult(lastScan);
    return lastScan;
  };

  ctx.subscriptions.push(
    diagnostics,
    vscode.window.registerTreeDataProvider('contextDoctor.heatmap', provider),

    vscode.commands.registerCommand('contextDoctor.refresh', () => refresh()),

    vscode.commands.registerCommand('contextDoctor.lint', async () => {
      const root = workspaceRoot();
      if (!root) {
        void vscode.window.showWarningMessage('Open a folder first.');
        return;
      }
      if (!(await gate.consumeLintRun())) {
        return;
      }
      const issues = lintWorkspace(root, {
        warnTokens: cfg().get<number>('instructionFileWarnTokens', 2000),
        errorTokens: cfg().get<number>('instructionFileErrorTokens', 5000)
      });
      diagnostics.clear();
      const byFile = new Map<string, vscode.Diagnostic[]>();
      for (const i of issues) {
        const line = Math.max(0, i.line - 1);
        const d = new vscode.Diagnostic(new vscode.Range(line, 0, line, 200), i.message, SEVERITY[i.severity]);
        d.source = 'Context Doctor';
        d.code = i.rule;
        const list = byFile.get(i.file) ?? [];
        list.push(d);
        byFile.set(i.file, list);
      }
      for (const [rel, list] of byFile) {
        diagnostics.set(vscode.Uri.file(path.join(root, rel)), list);
      }
      void vscode.window.showInformationMessage(
        issues.length === 0
          ? 'Context Doctor: no issues found in AI instruction files.'
          : `Context Doctor: ${issues.length} issue(s) found. See the Problems panel.`
      );
    }),

    vscode.commands.registerCommand('contextDoctor.generateIgnore', async () => {
      if (!(await gate.requirePro('Ignore-file generation'))) {
        return;
      }
      const root = workspaceRoot();
      if (!root) {
        return;
      }
      const scan = lastScan ?? (await refresh());
      if (!scan) {
        return;
      }
      const suggestions = suggestIgnore(scan);
      if (suggestions.length === 0) {
        void vscode.window.showInformationMessage('Nothing obvious to ignore — nice and lean.');
        return;
      }
      const target = await vscode.window.showQuickPick(
        ['.claudeignore', '.cursorignore', '.aiignore'],
        { title: 'Write suggestions to which ignore file?' }
      );
      if (!target) {
        return;
      }
      const targetPath = path.join(root, target);
      if (fs.existsSync(targetPath)) {
        const ok = await vscode.window.showWarningMessage(
          `${target} already exists. Overwrite it?`, { modal: true }, 'Overwrite'
        );
        if (ok !== 'Overwrite') {
          return;
        }
      }
      fs.writeFileSync(targetPath, renderIgnoreFile(suggestions), 'utf8');
      const saved = suggestions.reduce((s, x) => s + x.tokensSaved, 0);
      void vscode.window.showInformationMessage(`Wrote ${target}: could save ~${formatTokens(saved)} tokens (estimate).`);
      void vscode.window.showTextDocument(vscode.Uri.file(targetPath));
    }),

    vscode.commands.registerCommand('contextDoctor.copyContextPack', async () => {
      const scan = lastScan ?? (await refresh());
      if (!scan) {
        void vscode.window.showWarningMessage('Open a folder first.');
        return;
      }
      const picks = await vscode.window.showQuickPick(
        scan.files.slice(0, 200).map(f => ({ label: f.relPath, description: `~${formatTokens(f.tokens)} tokens`, file: f })),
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

  void refresh();
}

export function deactivate(): void {
  // nothing to clean up; subscriptions are disposed by VS Code
}
