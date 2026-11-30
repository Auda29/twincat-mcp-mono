export function sourceLineSnippet(text: string, offset: number, column: number): string {
  const lineStart = Math.max(0, offset - column + 1);
  // Keep the evidence anchor visible even for long lines or compact XML.
  const start = Math.max(lineStart, offset - 120);
  const window = text.slice(start, start + 240);
  const newline = window.search(/[\r\n]/);
  return newline === -1 ? window : window.slice(0, newline);
}
