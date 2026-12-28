import assert from "node:assert/strict";
import test from "node:test";
import { tableData, type BatchSource, type Mode } from "../src/batch-data.ts";
import { initialViewSettings } from "../src/batch-views-tree.ts";
import { newTableColumns } from "../src/new-table-columns.ts";
import { tableDefaults } from "../src/table-defaults.ts";

const l = (en: string) => en;
const source: BatchSource = {
  id: "workspace", saved: false, samples: ["T1", "T2"].map((name, i) => ({
    id: "s" + i, name, group: "Group", specimenId: "sp", projectSpecimenNo: "008",
    time: "10:00", plate: "Synthetic", well: "A" + (i+1), events: 5,
    populations: [{id: "", name: "", parentId: null, count: 5, reason: null, measurements: []}],
  })),
};
const lead = ["projectSpecimenNo", "group", "sample", "time"];
const schema = (mode: Mode, data = source) => tableData({ source: data, l }, mode, "count").columns;

test("Draft info columns follow the selected table type without altering the saved schema", () => {
  for (const m of ["samples","rows","cycle","proliferation","specimens"] as const) {
    const cols = schema(m);
    const original = structuredClone(cols);
    const initial = newTableColumns(cols, source, m);
    const ids = initial.filter(c => !c.hidden).map(c => c.id);
    const expected = m === "samples" ? lead : m === "specimens" ? ["projectSpecimenNo","group","specimenTime"]
      : m === "rows" ? [...lead,"gate"] : [...lead,"fitPlot","gate","parameter"];
    assert.deepEqual(ids.slice(0, expected.length), expected);
    if (m === "samples" || m === "specimens") assert.deepEqual(ids, expected);
    assert.deepEqual(cols, original);
    assert.deepEqual(initial.map(c => c.id).sort(), cols.map(c => c.id).sort());
    assert.equal(newTableColumns(cols, {...source, saved: true}, m), cols);
  }
  for (const m of ["channels","gates"] as const) {
    const cols = schema(m);
    assert.equal(newTableColumns(cols, source, m), cols);
  }
});

test("Named tables honor explicit visibility and aliases, including the shared time preference", () => {
  const configured = {well:{visible:true}, time:{name:"Clock"}, sample:{visible:false}};
  const named = initialViewSettings("table", source, l, {session:{}, configured});
  assert(named.type === "table");
  assert.deepEqual(named.shown, ["projectSpecimenNo", "group", "time", "well"]);
  assert.deepEqual(named.aliases, [{id:"time",name:"Clock"}]);
  const cols = newTableColumns(schema("specimens"), source, "specimens");
  assert.deepEqual(tableDefaults(cols,false,configured).aliases, [{id:"specimenTime",name:"Clock"}]);
});

test("Specimen summaries display only unambiguous acquisition times", () => {
  for (const time of ["10:00", "10:01", ""]) {
    const data = {...source,samples:[source.samples[0],{...source.samples[1],time}]};
    const {rows} = tableData({source:data, l}, "specimens", "count");
    assert.equal(rows.length,1);
    assert.equal(rows[0].cells.specimenTime,time === "10:00" ? "10:00" : null);
  }
});
