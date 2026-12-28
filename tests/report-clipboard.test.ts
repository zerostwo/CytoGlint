import test from "node:test";
import assert from "node:assert/strict";
import type { Sample } from "../src/types";
import { reportFormat, reportItem, type ReportItem } from "../src/report-layout.ts";
import { reportPlotKey } from "../src/report-bindings.ts";
import { pasteObjects } from "../src/report-objects.ts";
import { copySelection, reportClipboard, resolveSelection } from "../src/report-clipboard.ts";

function sample(id: string) {
  return {
    id, name: id, channels: [{ name: "A" }, { name: "B" }], gates: [],
    plots: [{ id: id + "1", name: "Scatter", kind: "scatter", population_gate_id: null,
      settings: { x: 0, y: 1 }, visible: true }],
  } as unknown as Sample;
}
const a = sample("a"), b = sample("b");
const find = (id: string) => [a, b].find(s => s.id === id);
const plot = (s: Sample) => reportItem("plot", { text: reportPlotKey(s.id, s.plots[0].id) });
function capture(row: ReportItem[], source?: Sample) {
  const context = { session: {} };
  assert(copySelection(context, { rows: [row], page: 0, first: row[0].id }, false, "A", source, false));
  return reportClipboard(context)!;
}
const unexpected = (): never => { throw Error("unexpected confirmation"); };

test("clipboard is isolated by session, scope and NCF file + acquisition, without a live object reference", () => {
  const context = { session: {}, scope: "project", snapshot: { sha: "one", library: { sd: "1" } } };
  const box = reportItem("box");
  const star = reportItem("line");
  const data = { rows: [[box], [], [star]], first: star.id, page: 2 };
  assert(copySelection(context, data, false, "A", a, false));
  box.color = "#abcdef";
  const clip = reportClipboard(context)!;
  assert.equal(clip.count, 2);
  assert.notEqual(clip.selection.rows[0][0].color, box.color);
  assert.equal(reportClipboard({ ...context, session: {} }), undefined);
  assert.equal(reportClipboard({ ...context, scope: "changed" }), undefined);
  assert.equal(reportClipboard({ ...context, snapshot: { sha: "two", library: { sd: "1" } } }), undefined);
  assert.equal(reportClipboard({ ...context, snapshot: { sha: "one", library: { sd: "2" } } }), undefined);
  const copy = resolveSelection(clip, b, undefined, find, false, unexpected)!;
  const result = pasteObjects({ format: reportFormat, header: "", footer: "", landscape: false, pages: [[]] }, copy, 0)!;
  assert.equal(result.layout.pages.length, 3);
  assert.equal(result.layout.pages[2][0].id, result.selected[0]);
  assert.notEqual(result.selected[0], star.id);
  assert.deepEqual(result.layout.pages[1], []);
});

test("sample plot conversion asks before rebinding, preserves the selected anchor, and rejects ambiguous plots", () => {
  const item = plot(a), clip = capture([item,reportItem("text", { text: "{sample}" })], a);
  assert.equal(resolveSelection(clip, b, undefined, find, false, () => false), undefined);
  const copy = resolveSelection(clip, b, undefined, find, false, (from, to) => from === "A" && to === b)!;
  assert.equal(copy.first, copy.rows[0][0].id);
  assert.equal(copy.rows[0][0].text, plot(b).text);
  assert.equal(clip.selection.rows[0][0].text, item.text);
  assert.equal(resolveSelection(clip, b, "@file", find, false, unexpected)!.rows[0][0].ownerId, a.id);
  const dup = { ...b, plots: [b.plots[0], { ...b.plots[0], id: "other" }] };
  assert.throws(() => resolveSelection(clip, dup, undefined, () => dup, false, unexpected), /unique|ambiguous|match/i);
  assert.throws(() => resolveSelection(clip, b, "other", () => undefined, false, unexpected), /original sample/);
});

test("file and specimen links are all or nothing, with file-only audit records and matrices", () => {
  const one = { ...plot(a), ownerId: a.id };
  const two = { ...plot(b), ownerId: b.id };
  const mixed = capture([one, two]);
  assert.throws(() => resolveSelection(mixed, a, undefined, find, false, unexpected), /original sample/);
  assert.throws(() => resolveSelection(mixed, a, "@file", id => id === a.id ? a : undefined, false, unexpected));
  assert.throws(() => resolveSelection(mixed, a, "@file", id => ({ ...find(id)!, plots: [] }), false, unexpected));
  assert.deepEqual(resolveSelection(mixed, a, "@file", find, false, unexpected)!.rows[0], [one, two]);
  assert.equal(resolveSelection(capture([one]), a, undefined, find, false, unexpected)!.rows[0][0].ownerId, undefined);
  for (const item of [reportItem("audit"), reportItem("matrix", { ownerId: "a",
      matrixRef: { type: "sample", id: "a", calculated: false, parameters: ["A"], first: 0, count: 1 } })]) {
    const clip = capture([item]);
    assert.throws(() => resolveSelection(clip, a, "specimen", find, false, unexpected));
    assert.equal(resolveSelection(clip, a, "@file", find, false, unexpected)!.rows[0][0].kind, item.kind);
  }
});

test("a failed cut cannot recall an older selection", () => {
  const ctx = { session: {} };
  const data = { rows: [[plot(a)]], first: "sample", page: 0 };
  assert(copySelection(ctx, data, false, "A", a, false));
  assert.throws(() => copySelection(ctx, data, false, "B", b, false));
  assert.equal(reportClipboard(ctx), undefined);
});
