import test from "node:test";
import assert from "node:assert/strict";
import { annotationCells, annotationFields } from "../src/annotation-fields.ts";
import { needsOriginal, reportPlate, resolveText, sourceFields } from "../src/report-fields.ts";
import { visualDefaults } from "../src/report-batch.ts";
import { delimited, liveSource, tableData } from "../src/batch-data.ts";
import { columnPrefs } from "../src/batch-grid.ts";
import type { Sample, Workspace } from "../src/types";
import type { Snapshot } from "../src/ncf-data";

const sample = (id: string, key: string, note: string) => ({
  id, name: "Repeated", gates: [], events: 100, channels: [], location: {plate: "A", well: "C4"},
  annotations: { note, keywords: { [key]: "=field " + id, operator: "working" } },
}) as unknown as Sample;
const a = sample("a", "Lot", "alpha {sampleId}");
const b = sample("b", "Lot%{工}", "beta");
const w = {
  samples: [a, b], explicit_experiment_hierarchy: true,
  experiment_hierarchy: { nodes: [{ kind: "specimen", sample_ids: ["a"], id: "opaque", name: "Set" }] },
} as unknown as Workspace;
const record = { sample_id: a.id, notes: "source", keywords: {
  "$FIL": "raw.fcs", "$cyt": "instrument", "$OP": "O", "$DATE": "10-JUL-2025", "$BTIM": "14:23:01",
  "SPECIMEN NO": "A4", "EXPERIMENT_TEMPLATE": "Panel", "Lot": "source lot",
} };
const l = (en: string) => en;

test("Original fields and working values resolve separately in a single nonrecursive pass", () => {
  const source = sourceFields(w, a, record);
  const text = "{notes} {workingNote} {keyword:Lot} {operator} {keyword:operator} {specimen} {specimenNo}";
  assert.equal(resolveText(text, a, 0, 1, source), "source alpha {sampleId} =field a O working Set A4");
  assert.equal(resolveText("{file} {runTime} {cytometer} {template} {page}/{pages}", a, 2, 5, source),
    "raw.fcs 10-JUL-2025 14:23:01 instrument Panel 3/5");
  assert.equal(needsOriginal(text), true);
  assert.equal(needsOriginal("{keyword:operator} {workingNote}"), false);
  assert.equal(resolveText("{constructor} {__proto__} {keyword:__proto__}", a, 0, 1), "{constructor} {__proto__} —");
  assert.throws(() => sourceFields(w, b, record));
  assert.throws(() => sourceFields(w, {...a}, record));
});
test("Keyword tokens round-trip special names and never reuse an adjacent sample", () => {
  const key = annotationFields([a, b]).find(([, name]) => name.includes("Lot%"))![0];
  assert.equal(key, "keyword:Lot%25%7B工%7D");
  assert.equal(resolveText("{" + key + "}", b, 0, 1), "=field b");
  assert.equal(resolveText("{" + key + "}", a, 0, 1), "—");
  assert.equal(resolveText("{keyword:Lot} {notes} {operator}", b, 0, 1), "— — —");
  assert.equal(visualDefaults({sampleFields:["workingNote", key]}).sampleFields, undefined);
});
test("Missing and conflicting specimen numbers are distinct from project IDs or sample number", () => {
  const original = sourceFields(w, a, {sample_id: a.id, keywords: {"$SMNO": "008"}});
  assert.equal(resolveText("{specimenNo} {sampleId} {specimen}", a, 0, 1, original), "— a Set");
  const ambiguous = sourceFields(w, a, {sample_id: a.id, keywords: {"SPECIMEN_NO":"A", "SPECIMEN NO":"B"}});
  assert.equal(ambiguous.specimenNo, undefined);
  assert.equal(sourceFields({...w, explicit_experiment_hierarchy:false}, a, record).specimen, undefined);
});
test("Only the bound well can supply NCF identity and acquisition time", () => {
  const one = {...w, active_id: a.id, samples: [a]};
  const snap = { library: {sd: "2"}, name: "file.ncf", samples: [
    {id:"2",well:"C4",events:100,time:"2025-01-02",version:"v1"},
  ] } as unknown as Snapshot;
  assert.equal(sourceFields(one, a, record, snap).runTime, "2025-01-02");
  assert.equal(sourceFields(one, a, record, snap).file, "file.ncf");
  snap.library!.sd = "3";
  assert.equal(sourceFields(one, a, record, snap).file, "raw.fcs");
  snap.library!.sd = "2";
  snap.samples[0].events++;
  assert.equal(sourceFields(one, a, record, snap).runTime, "10-JUL-2025 14:23:01");
});
test("Live fields are opt-in, text only, CSV safe and not applied to aggregate or saved NCF rows", () => {
  const source = liveSource([a,b], w);
  const base = tableData({source, l}, "samples", "count");
  assert.equal(base.columns.find((c) => c.id === "workingNote")?.hidden, true);
  assert.equal(base.columns.find((c) => c.id === "keyword:Lot")?.hidden, true);
  assert.equal(base.rows[0].cells.workingNote, a.annotations!.note);
  assert.equal(base.rows[1].cells["keyword:Lot"] ?? null, null);
  assert.equal(base.inputs.some((c) => c.id === "keyword:Lot"), false);
  assert.equal(delimited([[base.rows[0].cells["keyword:Lot"]]], "\t"), "'=field a\r\n");
  const session = {}, pref = columnPrefs(session, source, "samples");
  pref.save([], Object.keys(annotationCells(a)));
  assert.deepEqual(columnPrefs(session, source, "samples").value!.visible, Object.keys(annotationCells(a)));
  const older = tableData({source: {...source, saved:true}, l}, "samples", "count");
  assert.equal(older.columns.some((c) => c.id === "workingNote"), false);
  assert.equal(older.rows[0].cells.workingNote, undefined);
  assert.equal(tableData({source,l},"specimens","count").columns.some((c) => c.id === "workingNote"), false);
});

test("Plate and template labels distinguish raw location, mapped position, missing and conflicting tags", () => {
  const source=sourceFields(w,a,{sample_id:a.id,keywords:{
    "$PLATEID":"Original", "$WELLID":"B3", "PLATE_BARCODE":"B55", "PLATE_DESCRIPTION":"Control {sample}",
    "EXPERIMENT_TEMPLATE":"Panel", "Experiment Template":"Conflicting",
  }});
  const text=resolveText("{plateInfo}",a,0,1,source,true);
  assert.match(text,/原始孔板 \/ 孔位 · Original \/ B3/);
  assert.match(text,/项目位置 · A \/ C4/);
  assert.match(text,/条码 · B55.*Control {sample}/);
  assert.equal(resolveText("{templateInfo}",a,0,1,source),"Experiment template · —");
  assert.equal(needsOriginal("{plateInfo}"),true);
  assert.equal(needsOriginal("{templateInfo}"),true);
  assert.equal(sourceFields(w,a,{sample_id:a.id,keywords:{"$PLATEID":"Old","$plateID":"Other"}}).plateId,undefined);
  assert.equal(resolveText("{plateBarcode} {plateId}",b,0,1),"— —");
});

test("project specimen numbers are per owner, distinct from source numbers and never reinterpreted as tokens", () => {
  const local: Sample = { ...a, projectSpecimenNo:"007-{operator}", annotations:undefined };
  const view = { ...w, samples:[local, b] };
  const source = sourceFields(view, local, record);
  const token = "{projectSpecimenNo}";
  assert.equal(resolveText(token+" {specimenNo}", local, 0, 1, source), "007-{operator} A4");
  assert.equal(resolveText(token, b, 0, 1), "—");
  assert.equal(needsOriginal(token), false);
  assert.equal(annotationFields(view.samples).filter(([key]) => key === "projectSpecimenNo").length, 1);
  assert.equal(annotationFields(w.samples).some(([key]) => key === "projectSpecimenNo"), false);
  const live = liveSource(view.samples, view, new Map(), false, [], undefined,
    {details:[{ sample_id:b.id, keywords:{} },record]});
  const table = (mode:"samples"|"rows"|"specimens") => tableData({ source:live, l }, mode, "count");
  const tab = table("samples");
  assert.equal(tab.columns.filter(c => c.id === "projectSpecimenNo" && !c.hidden).length, 1);
  assert.deepEqual(tab.rows.map(r=>[r.cells.projectSpecimenNo, r.cells.specimenNo]), [["007-{operator}","A4"],[null,null]]);
  assert.ok(table("rows").columns.find(c=>c.id==="projectSpecimenNo")?.hidden);
  assert.equal(table("specimens").rows[0].cells.projectSpecimenNo,"007-{operator}");
  const formula = annotationCells({projectSpecimenNo:"=99"});
  assert.equal(delimited([[formula.projectSpecimenNo]], ","), "\ufeff\"'=99\"\r\n");
});

test("Project plate names are literal report labels, separate from original fields and NCF matching", () => {
  const local: Sample = { ...a, project_plate: {id: 17, name: "Panel {operator}"} };
  const view = { ...w, active_id: local.id, samples: [local] };
  const snap = { library: {sd: "2"}, name: "file.ncf", samples: [
    {id:"2",well:"C4",events:100,time:"2025-01-02"},
  ] } as unknown as Snapshot;
  const data = { sample_id:a.id, keywords:{
    "$PLATEID":"Instrument", "$WELLID":"B3", "PLATE_BARCODE":"B55", "PLATE_DESCRIPTION":"Source",
  }};
  const original = sourceFields(view, local, data);
  assert.equal(resolveText("{plate} / {well} | {location}", local, 0, 1),
    "17 · Panel {operator} / C4 | 17 · Panel {operator} · C4");
  assert.equal(resolveText("{plateId} {plateBarcode} {plateDescription} {sourceWell}",local,0,1,original),
    "Instrument B55 Source B3");
  assert.match(resolveText("{plateInfo}",local,0,1,original),
    /Source plate \/ well · Instrument \/ B3.*Project position · 17 · Panel \{operator\} \/ C4.*Barcode · B55.*Description · Source/);
  const ncf = sourceFields(view, local, data, snap);
  assert.equal(ncf.sourceWell,"C4");
  assert.equal(ncf.file,"file.ncf");
  assert.equal(ncf.plateId,"Instrument");
  assert.equal(reportPlate(a),"A");
  assert.equal(reportPlate({...local, location:null}),undefined);
  const blank = {...local, project_plate:{id:7, name:"  "}};
  assert.equal(resolveText("{plate} | {location}",blank,0,1),"7 | 7 · C4");
  assert.match(resolveText("{plateInfo}",blank,0,1,original,true),/项目位置 · 7 \/ C4/);
  assert.deepEqual(local.location,{plate:"A",well:"C4"});
});
