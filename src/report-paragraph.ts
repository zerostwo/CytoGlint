export type ParagraphCommand = "bullets" | "indent" | "outdent";

// Use plain prefixes so fields remain live and existing report templates,
// rendered pages and undo histories all carry the same text.
export function reportParagraph(text: string, start: number, end: number, command: ParagraphCommand) {
  const lineStart = text.slice(0, start).lastIndexOf("\n") + 1;
  const through = end > start && text[end - 1] === "\n" ? end - 1 : end;
  const newline = text.indexOf("\n", through);
  const lineEnd = newline === -1 ? text.length : newline;
  const lines = text.slice(lineStart, lineEnd).split("\n");
  const marked = /^[ \t]*• /;
  const remove = command === "bullets" && lines.every(line => marked.test(line));
  let position = start, selectionEnd = end;
  let offset = lineStart;
  const changes = lines.map(line => {
    if (command === "bullets" && !remove && marked.test(line)) {
      offset += line.length + 1;
      return line;
    }
    const indent = line.match(/^[ \t]*/)?.[0].length ?? 0;
    const at = command === "bullets" ? indent : 0;
    const replaced = command === "outdent" ? line.match(/^(?:\t| {1,2})/)?.[0].length ?? 0 : remove ? 2 : 0;
    const prefix = command === "indent" ? "  " : command === "outdent" || remove ? "" : "• ";
    const shift = (p:number) => p < offset + at ? 0 : prefix.length - Math.min(replaced, p - offset - at);
    if (start === end || start !== lineStart) position += shift(start);
    selectionEnd += shift(end);
    offset += line.length + 1;
    return line.slice(0, at) + prefix + line.slice(at + replaced);
  });
  const value = text.slice(0, lineStart) + changes.join("\n") + text.slice(lineEnd);
  if (value.length > 5000) return;
  return { value, position, selectionEnd };
}
