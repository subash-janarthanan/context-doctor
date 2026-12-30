import * as vscode from 'vscode';
import { findToken } from './core/text';

export const DIAGNOSTIC_SOURCE = 'Context Doctor';

/**
 * Lightbulb fixes for Context Doctor diagnostics. Every edit is marked `needsConfirmation`, so
 * VS Code shows a before/after preview and the user must accept it; nothing changes silently.
 */
export class LintFixProvider implements vscode.CodeActionProvider {
  static readonly kinds = [vscode.CodeActionKind.QuickFix];

  provideCodeActions(doc: vscode.TextDocument, _range: vscode.Range, ctx: vscode.CodeActionContext): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];
    for (const d of ctx.diagnostics) {
      if (d.source !== DIAGNOSTIC_SOURCE) {
        continue;
      }
      const line = d.range.start.line;
      if (d.code === 'duplicate-line') {
        actions.push(this.make(d, 'Remove duplicate line', edit => edit.delete(doc.uri, wholeLine(doc, line), meta('Remove duplicate line'))));
      } else if (d.code === 'stale-path') {
        const tok = /`([^`]+)`/.exec(d.message)?.[1];
        const span = tok ? findToken(doc.lineAt(line).text, tok) : undefined;
        if (tok && span) {
          const range = new vscode.Range(line, span[0], line, span[1]);
          actions.push(this.make(d, `Remove reference to ${tok}`, edit => edit.delete(doc.uri, range, meta('Remove stale path'))));
        }
      }
    }
    return actions;
  }

  private make(
    d: vscode.Diagnostic,
    title: string,
    build: (edit: vscode.WorkspaceEdit) => void
  ): vscode.CodeAction {
    const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
    action.diagnostics = [d];
    action.edit = new vscode.WorkspaceEdit();
    build(action.edit);
    return action;
  }
}

function meta(label: string): vscode.WorkspaceEditEntryMetadata {
  return { label, needsConfirmation: true };
}

/** Range covering the whole line including its line break (or the preceding break on the last line). */
function wholeLine(doc: vscode.TextDocument, line: number): vscode.Range {
  if (line < doc.lineCount - 1) {
    return new vscode.Range(line, 0, line + 1, 0);
  }
  if (line > 0) {
    return new vscode.Range(line - 1, doc.lineAt(line - 1).text.length, line, doc.lineAt(line).text.length);
  }
  return doc.lineAt(line).range;
}
