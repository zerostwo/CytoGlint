import test from "node:test";
import assert from "node:assert/strict";
import { replaceReportText } from "../src/report-text-edit.ts";

test("Replace only the selected report text, retaining surrounding field tokens", () => {
  const raw = "A {page} / {pages}";
  assert.deepEqual(replaceReportText(raw, { position: 2, selectionEnd: 8, direction: "backward" }, "🧭孔位"),
    { value: "A 🧭孔位 / {pages}", position: 6 });
  assert.deepEqual(replaceReportText(raw, { position: 0, selectionEnd: 2 }, ""),
    { value: "{page} / {pages}", position: 0 });
  assert.deepEqual(replaceReportText(raw, { position: 0, selectionEnd: raw.length }, ""),
    { value: "", position: 0 });
});

test("Paste plain text using normalized textarea offsets, including tabs, blank lines and spaces", () => {
  assert.deepEqual(replaceReportText("甲乙", { position: 1 }, " X\t\r\n\rY "),
    { value: "甲 X\t\n\nY 乙", position: 8 });
  assert.deepEqual(replaceReportText("ab", { position: 1 }, "<i>"),
    { value: "a<i>b", position: 4 });
});

test("Enforce the text limit after replacement without truncating data or splitting an added character", () => {
  const full = "A".repeat(5000);
  assert.equal(replaceReportText(full, { position: 4998, selectionEnd: 5000 }, "🧭")!.value.length, 5000);
  assert.equal(replaceReportText(full, { position: 4999, selectionEnd: 5000 }, "🧭"), undefined);
  assert.equal(replaceReportText(full, { position: 4999, selectionEnd: 5000 }, "\r\n")!.position, 5000);
  assert.equal(replaceReportText(full, { position: 5000 }, " "), undefined);
  assert.equal(replaceReportText("a", { position: 2 }, "Z"), undefined);
});
