import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { AnalysisService } from './analysisService';
import { renderDashboardHtml } from './core/dashboardHtml';

/** Singleton webview panel that re-renders whenever the analysis changes. */
export class Dashboard implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private readonly sub: vscode.Disposable;

  constructor(private readonly service: AnalysisService) {
    this.sub = service.onDidChange(() => this.render());
  }

  show(): void {
    if (this.panel) {
      this.panel.reveal();
      return;
    }
    this.panel = vscode.window.createWebviewPanel('contextDoctor.dashboard', 'Context Doctor', vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: []
    });
    this.panel.onDidDispose(() => (this.panel = undefined));
    this.panel.webview.onDidReceiveMessage(msg => this.onMessage(msg));
    this.render();
    if (!this.service.analysis) {
      void this.service.refreshAll();
    }
  }

  private render(): void {
    if (!this.panel) {
      return;
    }
    const nonce = crypto.randomBytes(16).toString('base64');
    this.panel.webview.html = renderDashboardHtml(this.service.analysis, nonce, this.panel.webview.cspSource);
  }

  /** Messages come from a webview, so treat them as untrusted: only act on known, validated shapes. */
  private onMessage(msg: unknown): void {
    const m = msg as { type?: unknown; file?: unknown; line?: unknown };
    const a = this.service.analysis;
    switch (m?.type) {
      case 'refresh':
        void this.service.refreshAll();
        break;
      case 'activate':
        void vscode.commands.executeCommand('contextDoctor.activateLicense');
        break;
      case 'generateIgnore':
        void vscode.commands.executeCommand('contextDoctor.generateIgnore');
        break;
      case 'open':
        if (a && typeof m.file === 'string' && (a.instructionFiles.some(f => f.relPath === m.file) || a.files.some(f => f.relPath === m.file))) {
          void vscode.commands.executeCommand('contextDoctor.revealIssue', m.file, Number(m.line) || 1);
        }
        break;
      case 'ignore':
        if (a && typeof m.file === 'string' && a.files.some(f => f.relPath === m.file)) {
          void vscode.commands.executeCommand('contextDoctor.ignoreFile', m.file);
        }
        break;
    }
  }

  dispose(): void {
    this.sub.dispose();
    this.panel?.dispose();
  }
}
