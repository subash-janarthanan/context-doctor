import * as vscode from 'vscode';
import { aggregateByTopFolder, ScanResult } from './core/scanner';
import { formatTokens } from './core/tokenizer';

/** Sidebar "heatmap": total, top folders, and the N largest files. */
export class HeatmapProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChange.event;

  private scan: ScanResult | undefined;
  private busy = false;

  constructor(private readonly topN: () => number) {}

  setScanning(): void {
    this.busy = true;
    this._onDidChange.fire();
  }

  setResult(scan: ScanResult | undefined): void {
    this.scan = scan;
    this.busy = false;
    this._onDidChange.fire();
  }

  getTreeItem(el: vscode.TreeItem): vscode.TreeItem {
    return el;
  }

  getChildren(el?: vscode.TreeItem): vscode.TreeItem[] {
    if (el) {
      return (el as GroupItem).children ?? [];
    }
    if (this.busy) {
      return [new vscode.TreeItem('Scanning…')];
    }
    if (!this.scan) {
      return [new vscode.TreeItem('Open a folder, then click refresh.')];
    }
    const { scan } = this;
    const total = new vscode.TreeItem(`Total: ~${formatTokens(scan.totalTokens)} tokens (estimate)`);
    total.description = `${scan.files.length} files`;
    total.iconPath = new vscode.ThemeIcon('pulse');
    if (scan.truncated) {
      total.tooltip = 'Scan hit the contextDoctor.maxFiles cap; numbers are partial.';
    } else if (scan.skippedDirs.length > 0) {
      total.tooltip = `Not counted (default skip list): ${scan.skippedDirs.join(', ')}`;
    }

    const folders = new GroupItem(
      'By top-level folder',
      aggregateByTopFolder(scan.files).slice(0, 15).map(f => {
        const item = new vscode.TreeItem(f.folder);
        item.description = `~${formatTokens(f.tokens)} · ${f.count} files`;
        item.iconPath = new vscode.ThemeIcon('folder');
        return item;
      })
    );

    const hogs = new GroupItem(
      `Top ${this.topN()} context hogs`,
      scan.files.slice(0, this.topN()).map(f => {
        const item = new vscode.TreeItem(f.relPath);
        item.description = `~${formatTokens(f.tokens)}`;
        item.iconPath = new vscode.ThemeIcon('file');
        item.command = { command: 'vscode.open', title: 'Open', arguments: [vscode.Uri.file(f.absPath)] };
        return item;
      }),
      vscode.TreeItemCollapsibleState.Expanded
    );

    return [total, hogs, folders];
  }
}

class GroupItem extends vscode.TreeItem {
  constructor(
    label: string,
    public readonly children: vscode.TreeItem[],
    state: vscode.TreeItemCollapsibleState = vscode.TreeItemCollapsibleState.Collapsed
  ) {
    super(label, state);
  }
}
