import { DriftReport, DriftResult } from './drift';

function markdown(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/`/g, '&#96;').replace(/\\/g, '&#92;').replace(/\|/g, '&#124;')
    .replace(/\[/g, '&#91;').replace(/\]/g, '&#93;').replace(/[\r\n]/g, ' ')
    .replace(/[*_]/g, c => `\\${c}`);
}

export function driftMarkdown(report: DriftReport): string {
  const lines = [
    '# Context Doctor: instruction drift', '',
    `Compared merge base \`${report.mergeBase}\` with head \`${report.head}\`.`,
    `Scanned **${report.instructionFiles}** instruction files: **${report.findings.length}** new findings, ` +
      `**${report.existingFindings}** existing findings, **${report.suppressed.length}** approved exceptions.`,
    ''
  ];
  if (report.exceptionsChanged) {
    lines.push('Exception configuration changed. Only exceptions already committed on the base branch were applied.', '');
  }
  if (report.notices.length) {
    lines.push('## Incomplete analysis', '', 'These references need clarification; this check cannot pass:', '');
    for (const notice of report.notices) {
      lines.push(`- ${markdown(notice.file)}:${notice.line}: ${markdown(notice.message)}`);
    }
    lines.push('');
  }
  if (report.findings.length) {
    lines.push('## New drift', '', '| Location | Finding | Suggested replacement | ID |', '| --- | --- | --- | --- |');
    for (const finding of report.findings) {
      lines.push(`| ${markdown(finding.file)}:${finding.line} | ${markdown(finding.message)} | ` +
        `${finding.suggestion ? markdown(finding.suggestion.replacement) : 'Manual review required'} | \`${finding.id}\` |`);
    }
    lines.push('', 'Review `instruction-drift.patch` before applying it. Suggestions are evidence-based, not semantic guarantees.', '');
  } else if (!report.notices.length) {
    lines.push('No newly introduced instruction drift detected.', '');
  }
  if (report.suppressed.length) {
    lines.push('## Approved exceptions', '');
    for (const { finding, exception } of report.suppressed) {
      lines.push(`- \`${finding.id}\` ${markdown(finding.file)}:${finding.line}: ${markdown(exception.reason)} ` +
        `(owner: ${markdown(exception.owner)}; expires: ${exception.expires}).`);
    }
    lines.push('');
  }
  for (const warning of report.exceptionWarnings) {
    lines.push(`- Warning: ${markdown(warning)}`);
  }
  return lines.join('\n') + '\n';
}

function annotationData(value: string): string {
  return value.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function annotationProperty(value: string): string {
  return annotationData(value).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

export function githubAnnotations(report: DriftReport, prefix = ''): string {
  const lines: string[] = [];
  const add = (level: string, file: string, line: number, message: string): void => {
    lines.push(`::${level} file=${annotationProperty(prefix + file)},line=${line},title=Instruction drift::${annotationData(message)}`);
  };
  for (const finding of report.findings) {
    add('error', finding.file, finding.line, `${finding.message} [${finding.id}]` +
      (finding.suggestion ? ` Suggested replacement: ${finding.suggestion.replacement}` : ''));
  }
  for (const notice of report.notices) {
    add('error', notice.file, notice.line, `Incomplete analysis: ${notice.message}`);
  }
  for (const warning of report.exceptionWarnings) {
    lines.push(`::warning title=Instruction drift::${annotationData(warning)}`);
  }
  return lines.join('\n');
}

export function driftText(report: DriftReport): string {
  return [
    `Instruction drift: ${report.findings.length} new, ${report.existingFindings} existing, ` +
      `${report.suppressed.length} suppressed; ${report.instructionFiles} instruction files.`,
    ...report.findings.map(f => `${f.file}:${f.line} [${f.rule}] ${f.message} (${f.id})` +
      (f.suggestion ? `\n  Suggestion: ${f.suggestion.replacement}` : '')),
    ...report.notices.map(n => `INCOMPLETE ${n.file}:${n.line}: ${n.message}`),
    ...report.exceptionWarnings.map(w => `WARNING ${w}`),
    ...(report.exceptionsChanged ? ['Exception changes in head are not yet approved; only base-branch exceptions apply.'] : [])
  ].join('\n');
}

/** All replacements are single-line edits against the exact head snapshot. */
export function driftPatch(result: DriftResult): string {
  const sections: string[] = [];
  const files = [...new Set(result.report.findings.filter(f => f.suggestion).map(f => f.file))].sort();
  for (const file of files) {
    const original = result.headSnapshot.read(file)!;
    let updated = original;
    const edits = result.report.findings.filter(f => f.file === file && f.suggestion).map(f => f.suggestion!)
      .sort((a, b) => b.start - a.start);
    let boundary = original.length;
    for (const edit of edits) {
      if (edit.end > boundary || /[\r\n]/.test(edit.replacement)) {
        throw new Error(`Cannot create a safe patch for overlapping or multiline edits in ${file}.`);
      }
      updated = updated.slice(0, edit.start) + edit.replacement + updated.slice(edit.end);
      boundary = edit.start;
    }
    const oldLines = original.split('\n');
    const newLines = updated.split('\n');
    const finalNewline = original.endsWith('\n');
    if (finalNewline) {
      oldLines.pop();
      newLines.pop();
    }
    const changed = oldLines.map((line, i) => line === newLines[i] ? -1 : i).filter(i => i >= 0);
    if (!changed.length) {
      continue;
    }
    const ranges: Array<{ start: number; end: number }> = [];
    for (const i of changed) {
      const start = Math.max(0, i - 3);
      const end = Math.min(oldLines.length, i + 4);
      const last = ranges[ranges.length - 1];
      if (last && start <= last.end) {
        last.end = end;
      } else {
        ranges.push({ start, end });
      }
    }
    const a = JSON.stringify(`a/${file}`);
    const b = JSON.stringify(`b/${file}`);
    sections.push(`diff --git ${a} ${b}`, `--- ${a}`, `+++ ${b}`);
    const emit = (prefix: string, text: string, index: number): void => {
      sections.push(prefix + text);
      if (!finalNewline && index === oldLines.length - 1) {
        sections.push('\\ No newline at end of file');
      }
    };
    for (const range of ranges) {
      const length = range.end - range.start;
      sections.push(`@@ -${range.start + 1},${length} +${range.start + 1},${length} @@`);
      for (let i = range.start; i < range.end; i++) {
        if (oldLines[i] === newLines[i]) {
          emit(' ', oldLines[i], i);
        } else {
          emit('-', oldLines[i], i);
          emit('+', newLines[i], i);
        }
      }
    }
  }
  return sections.length ? sections.join('\n') + '\n' : '';
}
