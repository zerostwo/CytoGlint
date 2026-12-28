export type TextRange = {
  position: number;
  selectionEnd?: number;
  direction?: "forward" | "backward" | "none";
};
export type TextUpdate = TextRange & { value: string };
export type TextHistory = { item: string; before: TextRange; after: TextRange };

export function textRange(input: HTMLTextAreaElement): TextRange {
  return { position: input.selectionStart, selectionEnd: input.selectionEnd, direction: input.selectionDirection };
}

// Textarea offsets and maxLength both count UTF-16 code units after newline normalization.
export function replaceReportText(value: string, range: TextRange, replacement: string): TextUpdate | undefined {
  const { position: start, selectionEnd: end = start } = range;
  const text = replacement.replace(/\r\n?/g, "\n");
  if (start < 0 || end < start || end > value.length || value.length - (end - start) + text.length > 5000) return;
  return { value: value.slice(0, start) + text + value.slice(end), position: start + text.length };
}
