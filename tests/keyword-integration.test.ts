import test from "node:test";
import assert from "node:assert/strict";
import type { Sample, Workspace } from "../src/types";
import { buildDetails, detailExport, type Subject } from "../src/sample-details.ts";
import {
  checkKey,
  savedNotes,
  noteChanges,
  editKeys,
  importNotes,
  exportNotes,
} from "../src/sample-annotations.ts";
import { resolveText } from "../src/report-fields.ts";
import { annotationFields } from "../src/annotation-fields.ts";
import { liveSource, tableData } from "../src/batch-data.ts";
import { eventPaths, nameFields, statisticalValues, defaults } from "../src/event-export.ts";
const ref = { uid: "f3ac0736-811f-4370-ba03-792758381265", table: "Table A", column: "events" };
const l = (en: string) => en;
function owners(): Subject[] {
  return ["a", "b"].map((id) => ({
    sample: {
      id,
      name: "Same",
      original_channels: [],
      channels: [],
      events: 10,
      gates: [],
      annotations: { note: "", keywords: { "#Arm": id }, statistics: { Rate: ref } },
      statistical_keywords: id === "a" ? { Rate: "0.1234567890123" } : undefined,
    } as unknown as Sample,
    record: { sample_id: id, keywords: { Rate: "source" } },
  }));
}
test("Custom # fields and statistics share a namespace and undo/redo keeps the binding", () => {
  for (const k of ["#NC", "#", "##bad", "#$bad", "#FLOWFORGE"]) assert.equal(checkKey(k, []), undefined);
  for (const k of ["#Arm", "@Visit"]) assert.equal(checkKey(k, []), k);
  const subjects = owners(),
    draft = savedNotes(subjects);
  assert.deepEqual(noteChanges(subjects, draft), []);
  assert.throws(() => editKeys(draft, ["a"], undefined, "RATE"));
  assert.throws(() => editKeys(draft, ["a"], "Rate", "#arm", true));
  const changed = editKeys(draft, ["b"], "Rate", "New", true);
  assert.deepEqual(
    noteChanges(subjects, changed).map((x) => x.id),
    ["b"],
  );
  assert.deepEqual(changed.get("b")?.statistics, { New: ref });
  assert.equal(editKeys(changed, ["b"], "New", undefined, true).get("b")?.statistics, undefined);
  assert.deepEqual(noteChanges(subjects, editKeys(changed, ["b"], "New", "Rate", true)), []);
});
test("Reference JSON never stores numerical results and rejects collisions or invalid bindings", async () => {
  const subjects = owners(),
    draft = savedNotes(subjects);
  const text = await exportNotes(subjects, draft);
  assert.equal(text.includes("0.123456"), false);
  assert.deepEqual(await importNotes(text, subjects), draft);
  for (const value of [
    { ...ref, uid: "x" },
    { ...ref, column: "statistic:Rate" },
    { ...ref, result: 9 },
  ]) {
    const doc = JSON.parse(text);
    doc.rows[0].statistics.Rate = value;
    await assert.rejects(importNotes(JSON.stringify(doc), subjects));
  }
  const doc = JSON.parse(text);
  doc.rows[1].keywords.RATE = "conflict";
  await assert.rejects(importNotes(JSON.stringify(doc), subjects));
});
test("Current raw values export precisely, missing rows and changed references stay blank", () => {
  const subjects = owners(),
    draft = savedNotes(subjects);
  const w = { samples: subjects.map((s) => s.sample) } as Workspace;
  const sheet = () => buildDetails("keywords", subjects, w, draft, l);
  assert.deepEqual(sheet().rows.find((r) => r.statistic)?.cells, ["Rate", 0.1234567890123, null]);
  assert.match(detailExport(sheet(), ",", l), /"Rate","Statistics",0\.1234567890123,/);
  draft.get("a")!.statistics!.Rate.column = "new";
  assert.deepEqual(sheet().rows.find((r) => r.statistic)?.cells, ["Rate", null, null]);
});
test("Reports and batch cells distinguish source/working/statistic for equal names and missing values", () => {
  const samples = owners().map((s) => s.sample);
  const w = { samples } as Workspace;
  const token = annotationFields(samples).find(([key]) => key === "statistic:Rate")![0];
  assert.equal(resolveText("{" + token + "}", samples[0], 0, 2), "0.1235");
  assert.equal(resolveText("{" + token + "}", samples[1], 1, 2), "—");
  const base = tableData({ source: liveSource(samples, w), l }, "samples", "count");
  assert.equal(base.rows[0].cells[token], "0.1235");
  assert.equal(base.rows[1].cells[token] ?? null, null);
  assert.equal(
    base.inputs.some((c) => c.id === token),
    false,
  );
  const options = nameFields(samples, [{ id: "a", date: null, keywords: { Rate: "source" } }]);
  const stat = options.find((o) => o.statistic)!;
  assert.equal(options.filter((o) => o.name === "Rate").length, 2);
  const paths = eventPaths(samples, undefined, [], defaults, [stat], "");
  assert.match(String(paths[0]), /0\.1234567890123/);
  assert.doesNotMatch(String(paths[1]), /0\.1234567890123/);
  assert.equal(statisticalValues(samples[1]), undefined);
  samples[0].statistical_keywords = { Rate: "0", extra: "3" };
  assert.deepEqual({ ...statisticalValues(samples[0]) }, { Rate: "0" });
});
