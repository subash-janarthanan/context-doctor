/**
 * Finds `tok` in `text`, widening to include surrounding backticks when present.
 * Returns [startColumn, endColumn] or undefined when the token is no longer on the line.
 */
export function findToken(text: string, tok: string): [number, number] | undefined {
  const idx = text.indexOf(tok);
  if (idx === -1) {
    return undefined;
  }
  let start = idx;
  let end = idx + tok.length;
  if (text[start - 1] === '`' && text[end] === '`') {
    start -= 1;
    end += 1;
  }
  return [start, end];
}
