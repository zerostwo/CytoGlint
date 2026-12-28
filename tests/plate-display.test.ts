import assert from "node:assert/strict";
import test from "node:test";
import { withReportPlates, reconcilePlateTypes, projectPlates, plateWriteLayouts } from "../src/plate-display.ts";
import { reportPlate, resolveText } from "../src/report-fields.ts";
import { splitPresentation, presentationFor, boundPresentation, embedPresentation } from "../src/project-presentation.ts";
import { readPlateInfos, type PlateInfo } from "../src/plate-identity.ts";
import type { Workspace } from "../src/types";

const records:PlateInfo[] = [
  {plate:"Source B",id:38,name:"Pilot",type:96},
  {plate:"Reserve",id:4,name:"Pilot",type:12},
  {plate:"Inactive",id:9,name:"Waiting",type:6}
];
const workspace = {samples:[
  {id:"s1",name:"A",events:100,channels:[],location:{plate:"Source B",well:"A3"}},
  {id:"s2",name:"B",events:50,channels:[],location:{plate:"Reserve",well:"C4"}},
  {id:"s3",name:"C",events:99,channels:[],location:{plate:"Otherwise",well:"D2"}},
  {id:"s4",name:"D",events:15,channels:[]}
]} as unknown as Workspace;

test("plate identity archive is optional, bound to the project and independent of event-bearing bytes",()=>{
  const session = '{"session":{"unchanged":true}}';
  assert.equal(presentationFor(workspace,{}),undefined);
  const data=presentationFor(workspace,{plateIdentities:records})!;
  const {text,presentation} = splitPresentation(embedPresentation(session,data));
  assert.equal(text,session);
  assert.deepEqual(readPlateInfos(boundPresentation(workspace,presentation)?.plateIdentities),records);
  assert.equal(boundPresentation({...workspace,samples:[...workspace.samples].reverse()},presentation),undefined);
  assert.deepEqual(readPlateInfos(boundPresentation(workspace,presentationFor(workspace,{workspaceTitle:true}))?.plateIdentities),[]);
});

test("report-only plate labels preserve mapping, source fields and unrelated samples",()=>{
  const before=structuredClone(workspace);
  assert.equal(withReportPlates(workspace,[]),workspace);
  const derived=withReportPlates(workspace,records);
  assert.deepEqual(derived.samples.map(reportPlate),["38 · Pilot","4 · Pilot","Otherwise",undefined]);
  assert.equal(derived.samples[2],workspace.samples[2]);
  assert.equal(derived.samples[3],workspace.samples[3]);
  const location=resolveText("{location} {plateId}",derived.samples[0],0,1,{plateId:"Instrument"});
  assert.equal(location,"38 · Pilot · A3 Instrument");
  assert.deepEqual(workspace,before);
});

test("stale types are reconciled per plate across acquired and planned wells, retaining inactive IDs",()=>{
  assert.equal(reconcilePlateTypes(records,workspace.samples,[]),records);
  const occupied=[{location:{plate:"Reserve",well:"A5"}}];
  const changed=reconcilePlateTypes(records,workspace.samples,occupied);
  assert.deepEqual(changed,[records[0],{plate:"Reserve",id:4,name:"Pilot"},records[2]]);
  assert.equal(records[1].type,12);
  assert.equal(reconcilePlateTypes(changed,workspace.samples,occupied),changed);
  const outside=[{location:{plate:"Source B",well:"P24"}}];
  assert.equal(reconcilePlateTypes(records,outside,[])[0].type,undefined);
});

test("unmodified experiment, work list and reports derive the same IDs without changing source names",()=>{
  const pending=[{location:{plate:"1",well:"C1"}},{location:{plate:"01",well:"B1"}},{location:{plate:" bad",well:"C2"}}];
  const index=projectPlates(workspace.samples,pending,[]);
  assert.deepEqual([...index.labels.values()],["2 · Source B","3 · Reserve","4 · Otherwise","1","5 · 01"]);
  assert.equal(index.byKey.get("Reserve")?.id,3);
  assert.deepEqual(withReportPlates(workspace,index.records).samples.map(reportPlate),
    ["2 · Source B","3 · Reserve","4 · Otherwise",undefined]);
  assert.equal(workspace.samples[0].location?.plate,"Source B");
  const saved=projectPlates(workspace.samples,pending,records);
  assert.equal(saved.labels.get("Source B"),"38 · Pilot");
  assert.equal(saved.labels.get("Reserve"),"4 · Pilot");
  assert.ok(!saved.byKey.has("Inactive"));
});

test("a wider grid preview cannot override the saved plate type during a rename",()=>{
  const preview=new Map<string,384>([["Reserve",384],["Unspecified",384]]);
  const physical=plateWriteLayouts(preview,records);
  assert.equal(physical.get("Reserve"),12);
  assert.equal(physical.get("Inactive"),6);
  assert.equal(physical.get("Unspecified"),384);
  assert.equal(preview.get("Reserve"),384);
});
