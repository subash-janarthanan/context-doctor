import { Analysis } from './analysis';
import { formatTokens } from './tokenizer';

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

/**
 * Renders the dashboard page. Pure (no vscode API) so it can be unit-tested.
 * Security: strict CSP with a per-render nonce; all dynamic text is HTML-escaped; bars are SVG
 * attributes (not inline styles, which the CSP forbids). Buttons carry data-* only; the extension
 * re-validates every message against the live analysis before acting on it.
 */
export function renderDashboardHtml(a: Analysis | undefined, nonce: string, cspSource: string): string {
  const csp = `default-src 'none'; style-src 'nonce-${nonce}' ${cspSource}; script-src 'nonce-${nonce}';`;
  const head = `<meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Context Doctor</title>
<style nonce="${nonce}">${CSS}</style>`;

  if (!a) {
    return `<!DOCTYPE html><html><head>${head}</head><body><h1>Context Doctor</h1>
<p class="muted">Open a folder to see your AI context report.</p></body></html>`;
  }

  const s = a.summary;
  const status = s.worst === 'ok' ? 'ok' : s.worst;
  const verdict = a.instructionFiles.length === 0
    ? 'No AI instruction files found in this workspace.'
    : s.total === 0
      ? 'Your instruction files look healthy.'
      : `${s.errors} error(s), ${s.warnings} warning(s), ${s.infos} hint(s) in your instruction files.`;

  const card = (label: string, value: string, cls = '') =>
    `<div class="card ${cls}"><div class="value">${escapeHtml(value)}</div><div class="label">${escapeHtml(label)}</div></div>`;

  const locked = a.hiddenIssues === 0 ? '' : `<div class="locked"><strong>${a.hiddenIssues} more finding${a.hiddenIssues === 1 ? '' : 's'} hidden.</strong>
The free tier shows the most severe findings only. <button id="activate" class="primary">Activate Pro to see all</button></div>`;

  const findings = a.instructionFiles.length === 0 ? '' : a.instructionFiles.map(f => {
    const issues = a.issues.filter(i => i.file === f.relPath).sort((x, y) => x.line - y.line);
    const rows = issues.length === 0
      ? '<li class="ok">No issues</li>'
      : issues.map(i => `<li class="${i.severity}"><button class="link" data-open="${escapeHtml(i.file)}" data-line="${i.line}">L${i.line}</button>
<span class="rule">${escapeHtml(i.rule)}</span> ${escapeHtml(i.message)}</li>`).join('');
    return `<h3><button class="link" data-open="${escapeHtml(f.relPath)}" data-line="1">${escapeHtml(f.relPath)}</button>
<span class="muted">~${formatTokens(f.tokens)} tokens</span></h3><ul>${rows}</ul>`;
  }).join('');

  const top = a.files.slice(0, 10);
  const max = Math.max(1, ...top.map(f => f.tokens));
  const bars = top.map(f => {
    const pct = Math.max(1, Math.round((f.tokens / max) * 100));
    return `<div class="bar-row"><span class="bar-name" title="${escapeHtml(f.relPath)}">${escapeHtml(f.relPath)}</span>
<svg class="bar" viewBox="0 0 100 10" preserveAspectRatio="none" role="img" aria-label="${f.tokens} tokens">
<rect width="100" height="10" class="track"/><rect width="${pct}" height="10" class="fill"/></svg>
<span class="bar-val">~${formatTokens(f.tokens)}</span>
<button data-ignore="${escapeHtml(f.relPath)}" title="Add to ignore file">Ignore</button></div>`;
  }).join('');

  const suggestions = a.suggestions.length === 0 ? '' : `<h2>Suggested ignore entries</h2>
<ul>${a.suggestions.slice(0, 8).map(x => `<li><code>${escapeHtml(x.pattern)}</code> <span class="muted">${escapeHtml(x.reason)} · ~${formatTokens(x.tokensSaved)} tokens</span></li>`).join('')}</ul>
<button id="gen" class="primary">Apply suggested ignore file</button>`;

  const body = `<header><h1>Context Doctor</h1><div><button id="refresh">Refresh</button></div></header>
<p class="verdict ${status}">${escapeHtml(verdict)}</p>
<div class="cards">
${card('Always-loaded per request (est.)', '~' + formatTokens(a.alwaysLoadedTokens))}
${card('Errors', String(s.errors), s.errors ? 'error' : '')}
${card('Warnings', String(s.warnings), s.warnings ? 'warning' : '')}
${card('Potential savings (est.)', '~' + formatTokens(a.potentialSavings))}
</div>
<h2>Instruction files</h2>${locked}${findings || '<p class="muted">Create a CLAUDE.md or AGENTS.md to get lint feedback.</p>'}
<h2>Biggest files${a.ignoredCount ? ` <span class="muted">(${a.ignoredCount} already ignored)</span>` : ''}</h2>${bars || '<p class="muted">Nothing to show.</p>'}
${suggestions}
<p class="muted foot">Token counts are estimates (~4 characters per token). Scanned ${a.scan.files.length} files${a.scan.skippedDirs.length ? `; not counted: ${escapeHtml(a.scan.skippedDirs.join(', '))}` : ''}.</p>`;

  return `<!DOCTYPE html><html><head>${head}</head><body>${body}<script nonce="${nonce}">${SCRIPT}</script></body></html>`;
}

const CSS = `
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:16px 24px;max-width:900px}
header{display:flex;justify-content:space-between;align-items:center}
h1{font-size:1.5em;margin:0}h2{margin:24px 0 8px;font-size:1.15em}h3{margin:16px 0 4px;font-size:1em}
.muted{color:var(--vscode-descriptionForeground);font-weight:normal;font-size:.9em}
.verdict{font-size:1.05em;padding:8px 12px;border-left:4px solid var(--vscode-charts-green);background:var(--vscode-editor-inactiveSelectionBackground)}
.verdict.error{border-color:var(--vscode-charts-red)}.verdict.warning{border-color:var(--vscode-charts-yellow)}.verdict.info{border-color:var(--vscode-charts-blue)}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:12px 0}
.card{border:1px solid var(--vscode-panel-border);border-radius:6px;padding:12px}
.card .value{font-size:1.6em;font-weight:600}.card .label{color:var(--vscode-descriptionForeground);font-size:.85em}
.card.error .value{color:var(--vscode-charts-red)}.card.warning .value{color:var(--vscode-charts-yellow)}
ul{list-style:none;padding:0;margin:0}li{padding:3px 0}li.error::before{content:'\\2716 ';color:var(--vscode-charts-red)}
li.warning::before{content:'\\26A0 ';color:var(--vscode-charts-yellow)}li.info::before{content:'\\2139 ';color:var(--vscode-charts-blue)}
li.ok::before{content:'\\2714 ';color:var(--vscode-charts-green)}
.rule{color:var(--vscode-descriptionForeground);font-size:.85em;margin:0 6px}
button{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground);border:0;padding:3px 10px;border-radius:3px;cursor:pointer}
button:hover{background:var(--vscode-button-secondaryHoverBackground)}
button.primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground);padding:6px 14px;margin-top:10px}
button.link{background:none;color:var(--vscode-textLink-foreground);padding:0;text-decoration:underline}
.bar-row{display:grid;grid-template-columns:minmax(120px,2fr) 3fr 60px auto;gap:8px;align-items:center;padding:2px 0}
.bar-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.bar{width:100%;height:12px}
.bar .track{fill:var(--vscode-editor-inactiveSelectionBackground)}.bar .fill{fill:var(--vscode-charts-orange)}
.locked{border:1px dashed var(--vscode-charts-yellow);border-radius:6px;padding:8px 12px;margin:8px 0}.locked button{margin-left:8px;margin-top:0}
.bar-val{text-align:right;font-variant-numeric:tabular-nums}.foot{margin-top:24px}
`;

const SCRIPT = `
const vscode = acquireVsCodeApi();
document.addEventListener('click', e => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.id === 'refresh') vscode.postMessage({ type: 'refresh' });
  else if (t.id === 'activate') vscode.postMessage({ type: 'activate' });
  else if (t.id === 'gen') vscode.postMessage({ type: 'generateIgnore' });
  else if (t.dataset.open) vscode.postMessage({ type: 'open', file: t.dataset.open, line: Number(t.dataset.line) || 1 });
  else if (t.dataset.ignore) vscode.postMessage({ type: 'ignore', file: t.dataset.ignore });
});
`;
