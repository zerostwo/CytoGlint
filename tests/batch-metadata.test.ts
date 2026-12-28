import { test } from "node:test";
import assert from "node:assert/strict";
import { batchMetadata, batchMetadataFields, type BatchMetadataInput } from "../src/batch-metadata.ts";
import { delimited, liveSource, savedSource, tableData } from "../src/batch-data.ts";
import type { SampleDetail } from "../src/sample-details";
import type { Snapshot } from "../src/ncf-data";
import type { Sample, Workspace } from "../src/types";

const sample = (id: string) => ({
  id, name: "Repeated", events: 12, location: { plate: "Assigned", well: "D4" },
  plots: [], channels: [], gates: [{ id: "g" + id, name: "P1", parent_id: null, count: 5 }],
  annotations: { note: "Draft", keywords: { "$OP": "Local", "GROUP_ID": "Local", "SPECIMEN_NO": "Local" } },
  statistical_keywords: { "$PLATEID": "Computed" },
}) as unknown as Sample;
const a = sample("a"), b = sample("b");
const w = {
  samples: [a,b], active_id: a.id, explicit_experiment_hierarchy: true,
  experiment_hierarchy: { nodes: [
    { kind: "group", id: "tree-group", name: "Branch", sample_ids: ["a","b"] },
    { kind: "specimen", id: "tree-specimen", name: "Project specimen", sample_ids: ["a","b"] },
  ] },
} as unknown as Workspace;
const first: SampleDetail = {
  sample_id: a.id, notes: "=raw note",
  keywords: {
    "$op": "Lab A", "$DATE": "19-DEC-2026", "$BTIM": "10:01:30.25", "$SMNO": "008",
    "Specimen No.": "00041", "SPECIMEN ID": "case-01", "Group Name": "Source group",
    "GROUPID": "0012", "GROUP_ID": "0012", "$PLATEID": "Original", "$WELLID": "B3",
    "PLATE_BARCODE": "031", "PLATE DESCRIPTION": "Plate A", "Unrelated": "not retained",
  },
};
const second: SampleDetail = { sample_id: b.id, keywords: { "$SMNO": "010" } };
const details = [second, first];
const live = (input?: BatchMetadataInput, workspace = w) =>
  liveSource(workspace.samples, workspace, new Map(), false, [], undefined, input);
const l = (en: string) => en;
const table = (input?: BatchMetadataInput) => tableData({ source: live(input), l }, "samples", "count");
const fields = batchMetadataFields.map(([id]) => id);

test("sample table binds original FCS metadata by ID, with independent project fields and no keyword leakage", () => {
  const data = table({ details });
  const [one,two] = data.rows.map(r => r.cells);
  assert.deepEqual(Object.fromEntries(fields.map(id => [id, one[id]])), {
    specimenNo: "00041", caseNumber: null, sourceSpecimenId: "case-01", sourceSampleId: "008", sourceGroup: "Source group",
    groupId: "0012", operator: "Lab A", time: "19-DEC-2026 10:01:30.25", plateId: "Original",
    sourceWell: "B3", plateBarcode: "031", plateDescription: "Plate A", notes: "=raw note",
  });
  assert.equal(one.id, "a");
  assert.equal(one.specimenId, "tree-specimen");
  assert.equal(one.group, "Project specimen");
  assert.equal(one.plate, "Assigned");
  assert.equal(one.well, "D4");
  assert.equal(one.workingNote, "Draft");
  assert.equal(one["keyword:$OP"], "Local");
  assert.equal(delimited([[one.notes]], "\t"), "'=raw note\r\n");
  assert.equal(two.sourceSampleId, "010");
  for (const id of fields) if (id !== "sourceSampleId") assert.equal(two[id], null, id);
  assert.equal(JSON.stringify(data.rows).includes("not retained"), false);
  assert.equal(data.inputs.some(c => fields.some(id => id === c.id)), false);
});

test("new sample tables show specimen number and time before and after loading, without changing row or fit defaults", () => {
  const before = table(), after = table({ details });
  assert.deepEqual(before.columns, after.columns);
  const visible = new Set(before.columns.filter(c => !c.hidden).map(c => c.id));
  assert.deepEqual(fields.filter(id => visible.has(id)), ["specimenNo", "time"]);
  for (const id of ["id","specimenId"]) assert.ok(!visible.has(id));
  for (const id of ["sample","group","plate","well","events"]) assert.ok(visible.has(id));
  const source = live({ details });
  for (const mode of ["rows", "gates", "channels", "cycle", "proliferation"] as const) {
    const data = tableData({source, l}, mode, "count");
    assert.ok(data.columns.find(c => c.id === "id" && !c.hidden));
    for (const id of fields) assert.ok(data.columns.find(c => c.id === id)?.hidden, mode + " " + id);
    assert.deepEqual(data.inputs, tableData({source:live(), l}, mode, "count").inputs);
  }
  const aggregate = tableData({source, l}, "specimens", "count");
  for (const id of fields) assert.ok(!aggregate.columns.some(c => c.id === id));
  const copy = tableData({ source, l, copies: [{id:"copy1",of:"sourceWell"}] }, "rows", "count");
  assert.deepEqual(copy.rows.map(r => r.cells.copy1), ["B3","B3",null,null]);
  const cn = tableData({ source, l: (_, zh) => zh }, "samples", "count");
  for (const [id,,zh] of batchMetadataFields) assert.equal(cn.columns.find(c => c.id === id)?.name, zh);
});

test("malformed, foreign, repeated or partial details cannot fill a neighboring row or override the schema", () => {
  for (const input of [
    [first], [first,first], [first,{...second,sample_id:"other"}], [first, null],
    [second,{...first, keywords:{"$OP": 1}}], [second,{...first, notes:{}}], [second,{...first,keywords:null}],
  ]) {
    const data = table({details:input as SampleDetail[]});
    assert.ok(data.rows.every(r => fields.every(id => r.cells[id] === null)));
    assert.deepEqual(data.columns, table().columns);
  }
  const metadata = batchMetadata(w, {details:[first]}, ["a"]);
  assert.equal(metadata.size,1);
  assert.equal(table({metadata}).rows[0].cells.operator,"Lab A");
  assert.equal(table({metadata}).rows[1].cells.operator,null);
  const other = live({metadata}, structuredClone(w));
  assert.ok(other.samples.every(s => !s.metadata));
  assert.equal(batchMetadata(w, {details:[first]}, ["b"]).size,0);
});

test("conflicting source spellings are blank and unlabeled IDs never stand in for other identifiers", () => {
  const conflict = { ...first, keywords: {
    ...first.keywords, "$OP":"Lab B", "SPECIMEN_NUMBER":"22", "specimen_id":"other",
    "GROUP_ID":"88", "GroupName":"other", "$plateid":"Other", "PLATE_ID":"Original", "$wellid":"C1",
    "PLATE BARCODE":"99", "Plate_Description":"other", "$smno":"100",
  }};
  const row = table({details:[second,conflict]}).rows[0].cells;
  for (const id of fields) if (id !== "time" && id !== "notes") assert.equal(row[id],null,id);
  assert.equal(row.time, "19-DEC-2026 10:01:30.25");
  const other = table({details:[second,{...first,keywords:{
    ...first.keywords, "SPECIMEN NO.":"999", "SPECIMEN_NO":"00041", "$btim":"12:00:00",
  }}]}).rows[0].cells;
  assert.equal(other.specimenNo,null);
  assert.equal(other.time,null);
  assert.equal(other.plateId,"Original");
});

test("immutable NCF rows keep their prior columns while live fields require a verified acquisition", () => {
  const one = {...w, samples:[a]};
  const t = { id:"12", sc:"3", group:"Original group", time:"2026-12-19 09:16", well:"D4",
    events:12, name:"NCF sample", spec:{plate:"2"}, gates:[], plots:[] };
  const snapshot = { library:{sd:"12"}, samples:[t] } as unknown as Snapshot;
  const row = (snapshot: Snapshot, workspace = one) =>
    tableData({source:live({snapshot},workspace), l},"samples","count").rows[0].cells;
  const valid = row(snapshot);
  assert.equal(valid.sourceGroup,t.group);
  assert.equal(valid.time,t.time);
  assert.equal(valid.sourceWell,t.well);
  assert.equal(batchMetadata(one,{details:[second],snapshot},["a"]).size,0);
  assert.equal(batchMetadata(one,{details:[],snapshot},["a"]).size,0);
  const bound = batchMetadata(one,{details:[first],snapshot},["a"]).get(a)!;
  assert.equal(bound.time,t.time);
  assert.equal(bound.sourceWell,t.well);
  for (const id of ["groupId", "sourceSampleId", "sourceSpecimenId", "specimenNo"]) assert.equal(valid[id],null);
  for (const snapshotBad of [
    {...snapshot, library:{sd:"11"}}, {...snapshot, samples:[t,t]},
    {...snapshot, samples:[t,{...t,well:"B1"}]},
    {...snapshot, samples:[{...t,events:11}]}, {...snapshot, samples:[{...t,well:"D5"}]},
  ]) assert.equal(row(snapshotBad as unknown as Snapshot).sourceGroup,null);
  assert.equal(row(snapshot,w).sourceGroup,null);
  assert.equal(row(snapshot,{...one,samples:[{...a,manual_location:true}]}).sourceWell,null);
  const saved = savedSource(snapshot);
  const data = tableData({source:saved,l},"samples","count");
  assert.deepEqual(data.columns.map(c => c.id),["sample","id","group","plate","well","events","time"]);
  assert.ok(data.columns.find(c => c.id === "id" && c.name === "SD" && !c.hidden));
  assert.ok(data.columns.find(c => c.id === "time" && !c.hidden));
  assert.ok(tableData({source:saved,l},"rows","count").columns.find(c=>c.id==="time")?.hidden);
  assert.equal(data.rows[0].cells.time,t.time);
});

test("case numbers resolve explicit source labels only, preserve zeros, and reject inconsistent spellings", () => {
  const row = (keywords: Record<string, string>) => table({details:[
    second, {...first, keywords:{...first.keywords, ...keywords}},
  ]}).rows[0].cells;
  assert.equal(row({"Case Number":"  00072  ", "case_no.":"00072"}).caseNumber, "00072");
  assert.equal(row({"CASE_NO":"001", "CaseNo":"003", "Case_Number":"015"}).caseNumber, null);
  assert.equal(row({"CASE NUMBER":"001", "case number":"002"}).caseNumber, null);
  assert.equal(row({"PATIENT_ID":"001", "Case ID":"003", "SPECIMEN NO":"00041"}).caseNumber, null);
  assert.equal(delimited([[row({"CaseNumber":"=demo"}).caseNumber]], "\t"), "'=demo\r\n");
});
