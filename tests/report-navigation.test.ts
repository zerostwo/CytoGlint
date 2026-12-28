import { test } from "node:test";
import assert from "node:assert/strict";
import { editReportPage, historyDestination, parsePageIndex, reportScopeLabels } from "../src/report-navigation.ts";
import { reportFormat, reportItem, type ReportLayout } from "../src/report-layout.ts";
import type { ExperimentNode } from "../src/types.ts";

const layout = (n: number): ReportLayout => ({
  format: reportFormat, landscape: false, header: "Case", footer: "Page",
  pages: Array.from({length: n}, (_, i) => [reportItem("text", {text: String(i)})]),
});

test("page numbers are one-based and input never rounds into another specimen", () => {
  assert.equal(parsePageIndex(" 01 ", 200), 0);
  assert.equal(parsePageIndex("200", 200), 199);
  for (const invalid of ["", "0", "201", "1.9", "1e2", "-1", "+1", "0x10", "3 1", "9007199254740992"])
    assert.equal(parsePageIndex(invalid, 200), undefined);
});

test("a blank page is inserted on the requested side without changing other pages", () => {
  const original = layout(3);
  const before = editReportPage(original, 1, "before")!;
  const after = editReportPage(original, 1, "after")!;
  assert.deepEqual(before.move, {from: 1, to: 1});
  assert.deepEqual(after.move, {from: 1, to: 2});
  assert.deepEqual(before.layout.pages.map(p => p[0]?.text), ["0", undefined, "1", "2"]);
  assert.deepEqual(after.layout.pages.map(p => p[0]?.text), ["0", "1", undefined, "2"]);
  assert.deepEqual(original.pages.map(p => p[0]?.text), ["0", "1", "2"]);
  assert.equal(original.pages[1], before.layout.pages[2]);
  assert.equal(original.pages[2], after.layout.pages[3]);
  assert.equal(before.layout.header, "Case");
});

test("undo and redo return to the exact side of inserted and removed pages after navigation", () => {
  const original = layout(3);
  for (const action of ["before", "after", "delete"] as const) {
    for (let i = 0; i < 3; ++i) {
      const edited = editReportPage(original, i, action)!;
      assert.equal(historyDestination({layout: original, move: edited.move}, false, 0), i);
      assert.equal(historyDestination(edited, true, 0), action === "before" ? i : action === "after" ? i + 1 : Math.min(i,1));
    }
  }
  assert.equal(historyDestination({layout: original}, false, 1), 1);
  assert.equal(historyDestination({layout: original}, true, 9), 2);
  assert.deepEqual(editReportPage(original, 1, "delete")!.layout.pages, [original.pages[0], original.pages[2]]);
});

test("one-page minimum, two-hundred-page maximum and invalid page selection are safe", () => {
  assert.equal(editReportPage(layout(1), 0, "delete"), undefined);
  const full = layout(200);
  for (const action of ["before", "after"] as const) assert.equal(editReportPage(full, 10, action), undefined);
  assert.equal(editReportPage(full, 199, "delete")!.layout.pages.length, 199);
  assert.equal(editReportPage(layout(199), 198, "after")!.move.to, 199);
  for (const bad of [-1, 0.5, 3, NaN]) assert.equal(editReportPage(layout(3), bad, "delete"), undefined);
});

test("disambiguate only repeated titles, without changing IDs or scope bindings", () => {
  const node = (id: string, name: string, parent_id: string | null, kind: ExperimentNode["kind"] = "group"): ExperimentNode =>
    ({ id, name, parent_id, kind, control: null, sample_ids: [] });
  const options = ["File", "Twin", "Twin", "Unique", "Twin"].map((label, i) => ({id: "n"+i, label}));
  const tree = { name: "File", nodes: [node("a", "A", null), node("b", "B", "a"),
    node("n1", "Twin", "b", "specimen"), node("n2", "Twin", "b", "specimen"),
    node("n4", "Twin", "c", "specimen"), node("c", "C", "c")]};
  const labels = reportScopeLabels(options, tree);
  assert.deepEqual(labels.map(o => o.id), options.map(o => o.id));
  assert.deepEqual(labels.map(o => o.label), ["File", "1 · Twin · A / B", "2 · Twin · A / B", "Unique", "4 · Twin · C"]);
  assert.equal(options[1].label, "Twin");
  assert.match(reportScopeLabels(options)[1].label, /n1$/);
});
