import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bindSubjects,
  buildDetails,
  detailExport,
  allDetailExport,
  type SampleDetail,
} from "../src/sample-details.ts";
import {
  copyKeyword,
  checkKey,
  editKeys,
  exportNotes,
  importNotes,
  savedNotes,
  noteChanges,
} from "../src/sample-annotations.ts";
import type { Workspace } from "../src/types";

const l = (en: string) => en;
const workspace = {
  samples: ["a", "b"].map((id, i) => ({
    id,
    name: "Same",
    events: 5,
    original_channels: [{ name: "FL", label: "CD", range: 80 }],
    channels: [{ name: "FL", label: "CD", range: 80 }],
    gates: [],
    plots: [],
    compensated: false,
    native_acquisition: i
      ? undefined
      : {
          detector_channels: { FL: "Laser1" },
          linear_gain: { status: "decoded", value: false },
          channel_gains: { status: "decoded", value: { Laser1: 0 } },
          height_qc: { status: "invalid", error: "private" },
          area_qc: { status: "decoded", value: { FL: 0.123456789 } },
          laser_powers: { status: "null" },
          laser_power_percentages: { status: "missing" },
          provenance: { private: true },
        },
  })),
  experiment_hierarchy: {
    nodes: [
      { id: "g", name: "Group", kind: "group", sample_ids: [] },
      { id: "s", kind: "specimen", name: "S1", parent_id: "g", sample_ids: ["a"] },
    ],
  },
} as unknown as Workspace;
const records: SampleDetail[] = [
  { sample_id: "b", keywords: { $CYT: "Beta", $VOL: "0010" } },
  {
    sample_id: "a",
    keywords: { $CYT: "Alpha", Tag: " =1+1", $CYTSN: "SerialA" },
    notes: "As recorded",
    merge_sources: [
      { sample_name: "input A", date: "d", time: "t", file: "a.fcs", events: 2, start: 1, end: 2 },
      { sample_name: "input B", date: "d", time: "t", file: "b.fcs", events: 3, start: 3, end: 5 },
    ],
  },
];
const ids = ["a", "b"],
  subjects = bindSubjects(workspace, ids, records);
test("detail rows bind only by requested ID even with duplicate labels and reordered results", () => {
  assert.deepEqual(
    subjects.map((x) => x.record.keywords.$CYT),
    ["Alpha", "Beta"],
  );
  for (const bad of [[records[0]], [records[0], records[0]], [records[0], { ...records[1], sample_id: "c" }]])
    assert.throws(() => bindSubjects(workspace, ids, bad));
  assert.throws(() => bindSubjects(workspace, ["b", "b"], records));
  const overview = buildDetails("overview", subjects, workspace, new Map(), l);
  assert.deepEqual(overview.rows.find((r) => r.cells[0] === "Group")?.cells, ["Group", "Group", null]);
});
test("instrument fields preserve zeros, explicit false, missing fields and full precision", () => {
  const table = buildDetails("instrument", subjects, workspace, new Map(), l);
  const text = detailExport(table, ",", l);
  assert.ok(!/private|invalid/.test(text));
  assert.ok(text.includes('"Gain · Laser1","Sample",0,'));
  assert.ok(text.includes("0.123456789"));
  assert.ok(text.includes('"Linear gain","Sample","No",'));
  assert.ok(text.includes('"Volume","$VOL",,"0010"'));
});
test("reported detector names belong only to matching original channels", () => {
  const w = structuredClone(workspace);
  w.samples[0].channels[0].name = "Working";
  const table = buildDetails("channels", bindSubjects(w, ids, records), w, new Map(), l);
  assert.equal(table.rows.length, 3);
  assert.equal(table.rows[0].cells.at(-1), "Laser1");
  assert.equal(table.rows[1].cells.at(-1), null);
});
test("merge inputs are shown only when contiguous and complete", () => {
  const sheet = buildDetails("merge", subjects, workspace, new Map(), l);
  assert.equal(sheet.rows.length, 2);
  assert.equal(sheet.rows[1].cells[5], "input B");
  for (const bad of [{ events: 2, end: 4 }, { start: 2 }, { end: 6 }]) {
    const items = structuredClone(records);
    Object.assign(items[1].merge_sources![1], bad);
    assert.throws(() => bindSubjects(workspace, ids, items));
  }
});
test("working keys are explicit, bounded and never change originals", () => {
  const copy = savedNotes(subjects),
    draft = editKeys(copy, ids, undefined, "Tag");
  for (const k of ["$DATE", "#NC", "__proto__", "constructor", "bad\tkey", " a\nb", "tag", "FLOWFORGE_x"])
    assert.equal(checkKey(k, ["Tag"]), undefined);
  draft.get("a")!.keywords.Tag = "+sum(A1:A3)";
  const csv = detailExport(buildDetails("keywords", subjects, workspace, draft, l), ",", l);
  assert.ok(csv.includes('"Tag","Working copy","\'+sum(A1:A3)"'));
  assert.ok(csv.includes('"Tag","Tag","\' =1+1"'));
  const moved = editKeys(draft, ["a"], "Tag", "Renamed");
  assert.equal(moved.get("a")!.keywords.Renamed, "+sum(A1:A3)");
  assert.equal(moved.get("b")!.keywords.Tag, "");
  assert.equal(editKeys(moved, ids, "Renamed", undefined).get("a")!.keywords.Renamed, undefined);
  assert.deepEqual(copy.get("a")!.keywords, {});
  assert.equal(subjects[0].record.keywords.Tag, " =1+1");
});
test("project drafts are detached, keyed by sample and send changed values only", () => {
  const current = structuredClone(subjects);
  const sample = current[0].sample;
  sample.sourceName = "Source";
  sample.annotations = { note:"mine", keywords:{ Arm:"A" } };
  const draft = savedNotes(current);
  assert.deepEqual(noteChanges(current, draft), []);
  draft.get(sample.id)!.keywords.Arm = "B";
  assert.equal(sample.annotations.keywords.Arm, "A");
  assert.deepEqual(noteChanges(current, draft), [
    {id:sample.id, source:"Source", events:sample.events, expected:sample.annotations,
     value:{note:"mine",keywords:{Arm:"B"}}}
  ]);
  assert.equal(savedNotes(subjects).get(sample.id)!.note, "");
});
test("portable JSON excludes original notes and identifiers, rejects edits bound to other samples", async () => {
  const edits = savedNotes(subjects);
  edits.set("a", { note: "work only", keywords: { Label: "保留" } });
  const raw = await exportNotes(subjects, edits);
  assert.doesNotMatch(raw, /As recorded|SerialA|Alpha|Beta|input B/);
  assert.deepEqual(await importNotes(raw, subjects), edits);
  await assert.rejects(importNotes(raw, subjects.slice(1)));
  const changed = structuredClone(subjects);
  changed[0].sample.events++;
  await assert.rejects(importNotes(raw, changed));
  for (const altered of [
    raw.replace("Label", "__proto__"),
    raw.replace("Label", "$CYT"),
    raw.replace("work only", "a".repeat(4097)),
  ])
    await assert.rejects(importNotes(altered, subjects));
});

test("one export can combine all tabs for only the checked samples", () => {
  const tabs: [import("../src/sample-details.ts").DetailTab, string, string][] = [
    ["keywords", "Keys", "关键字"],
    ["merge", "Inputs", "来源"],
    ["notes", "Notes", "备注"],
  ];
  const chosen = subjects.slice(0, 1);
  const value = allDetailExport(chosen, workspace, savedNotes(subjects), tabs, ",", l);
  assert.match(value, /Alpha/);
  assert.match(value, /input B/);
  assert.match(value, /As recorded/);
  assert.doesNotMatch(value, /Beta/);
  const fallback = structuredClone(chosen);
  fallback[0].record.keywords.$COM = "As recorded";
  const notes = buildDetails("notes", fallback, workspace, new Map(), l);
  assert.equal(notes.rows.filter((r) => r.cells.includes("As recorded")).length, 1);
});
test("copying a source keyword preserves sparse values and will not overwrite a working field", () => {
  const edits = savedNotes(subjects);
  const result = copyKeyword(edits, subjects, "Tag");
  assert.equal(result.get("a")!.keywords.Tag, " =1+1");
  assert.equal(result.get("b")!.keywords.Tag, "");
  assert.throws(() => copyKeyword(result, subjects, "Tag"));
  assert.throws(() => copyKeyword(result, subjects, "$CYT"));
});
test("file aliases, restored basis and working parameters keep separate identities", () => {
  const w = structuredClone(workspace),
    s = w.samples[0];
  s.source_original_channels = [{ name: "alias", label: "From file", range: 80 }];
  s.channels[0].name = "current";
  const table = buildDetails("channels", bindSubjects(w, ids, records), w, new Map(), l);
  assert.deepEqual(
    table.rows.slice(0, 3).map((r) => [r.cells[2], r.cells[4], r.cells[7]]),
    [
      ["Source", "alias", null],
      ["Restored basis", "FL", "Laser1"],
      ["Current", "current", null],
    ],
  );
});
test("NCF overview uses the current acquisition rather than generic hierarchy placeholders", () => {
  const s = structuredClone(workspace);
  s.active_id = "a";
  s.samples[0].location = { plate: "1", well: "B2" };
  const source = {
    file: "panel.ncf",
    sha: "source",
    tube: {
      id: "1",
      name: "Ctrl",
      group: "IFNG",
      well: "B2",
      events: 5,
      filtered: 2,
      time: "2026-12-12 23:14:54",
      version: "1",
    },
  };
  const rows = [{ sample_id: "a", keywords: {} }];
  const chosen = bindSubjects(s, ["a"], rows, source);
  const sheet = buildDetails("overview", chosen, s, new Map(), l);
  const values = Object.fromEntries(sheet.rows.map((r) => r.cells));
  assert.equal(values["Source group"], "IFNG");
  assert.equal(values["Source name"], "Ctrl");
  assert.equal(values["Acquisition time"], source.tube.time);
  assert.equal(values["Loaded events"], 5);
  assert.equal(values["Filtered events excluded"], 2);
  assert.equal(values.Specimen, undefined);
  assert.throws(() => bindSubjects(s, ["a"], rows, { ...source, tube: { ...source.tube, well: "B3" } }));
  assert.throws(() => bindSubjects(s, ["a"], rows, { ...source, tube: { ...source.tube, events: 6 } }));
  const edited = savedNotes(chosen);
  edited.set("a", { note: "first", keywords: {} });
  const other = bindSubjects(s, ["a"], rows, { ...source, sha: "other" });
  assert.equal(savedNotes(other).get("a")?.note, "");
});

test("merge labels belong to the original session and remain optional in exported details", () => {
  const copy = structuredClone(records);
  const sources = copy[1].merge_sources!;
  sources[1].sample_name = sources[0].sample_name;
  const build = () => buildDetails("merge", bindSubjects(workspace, ids, copy), workspace, new Map(), l);
  const old = build();
  assert.equal(old.headers.length, 11);
  for (const malformed of ["s00", "s01", "s9/ignored", "s0", "s1\n", "s12345678901234567"]) {
    sources[1].source_id_at_merge = malformed;
    assert.deepEqual(build(), old);
  }
  sources[0].source_id_at_merge = "s1000000000000000";
  const sheet = build();
  assert.deepEqual(sheet.headers.slice(0, -1), old.headers);
  assert.deepEqual(sheet.rows.map(row => row.cells.at(-1)), ["s1000000000000000", null]);
  assert.equal(sheet.rows[0].cells[0], "a");
  const csv = detailExport(sheet, ",", l);
  assert.ok(csv.includes("s1000000000000000"));
  assert.ok(!csv.includes("s12345678901234567"));
});
