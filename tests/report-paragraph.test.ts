import test from "node:test";
import assert from "node:assert/strict";
import { reportParagraph } from "../src/report-paragraph.ts";

test("Paragraph actions keep dynamic fields intact and select only intersecting lines", () => {
  const raw = "First\nAlpha\n{sample}\nLast";
  const bullet = reportParagraph(raw, 6, 21, "bullets")!;
  assert.deepEqual(bullet, {value:"First\n• Alpha\n• {sample}\nLast", position:6, selectionEnd:25});
  const indent = reportParagraph(bullet.value, 6, 25, "indent")!;
  assert.equal(indent.value, "First\n  • Alpha\n  • {sample}\nLast");
  assert.deepEqual(reportParagraph(indent.value, 6, 29, "outdent"), bullet);
  assert.deepEqual(reportParagraph(bullet.value, 6, 25, "bullets"), {value: raw, position: 6, selectionEnd: 21});
  assert.equal(reportParagraph("  • x\ny", 0, 7, "bullets")?.value, "  • x\n• y");
});
test("Paragraph actions preserve caret and blank lines and reject overflow atomically", () => {
  assert.deepEqual(reportParagraph("\nx", 0, 0, "bullets"), {value:"• \nx", position:2, selectionEnd:2});
  assert.deepEqual(reportParagraph("a\n  b", 3, 3, "outdent"), {value:"a\nb", position:2, selectionEnd:2});
  assert.deepEqual(reportParagraph("中文\n", 3, 3, "indent"), {value:"中文\n  ", position:5, selectionEnd:5});
  assert.equal(reportParagraph("x".repeat(4999), 0, 0, "bullets"), undefined);
  assert.equal(reportParagraph("x".repeat(4998), 0, 0, "indent")!.value.length, 5000);
});
