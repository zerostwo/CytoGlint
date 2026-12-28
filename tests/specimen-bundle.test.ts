import { test } from "node:test";
import assert from "node:assert/strict";
import { bindSpecimenBundle, readSpecimenBundle, specimenAssignments, specimenPresentation } from "../src/specimen-bundle.ts";
import { bundlePresentation, captureBundle } from "../src/sample-bundle.ts";
import { presentationFor } from "../src/project-presentation.ts";
import { automaticLayout } from "../src/report-layout.ts";
import { sampleOptionKey, sampleRules } from "../src/report-preferences.ts";
import { reportPlotKey } from "../src/report-bindings.ts";
import { archiveReports, readReports } from "../src/report-library.ts";
import { archiveBook, readBook, type ScopeDoc } from "../src/scope-book.ts";
import { autoRules } from "../src/scope-layout.ts";
import type { SpecimenClip } from "../src/specimen-template";
import type { Workspace,Sample } from "../src/types";

const first=(s:Sample)=>reportPlotKey(s.id,s.plots[0].id);
function fixture(manual=true){
  const w={
    samples:["A","B","C","D","E"].map(id=>({
      id,name:id,events:20,channels:[{name:"x",label:"X"},{name:"y",label:"Y"}],gates:[],
      plots:[{id:id+"1",name:"One",kind:"scatter",visible:true,settings:{x:0,y:1},population_gate_id:null}]
    })),
    experiment_hierarchy:{name:"test",nodes:[
      {id:"P",kind:"specimen",name:"Source",sample_ids:["A","B"]},
      {id:"Q",kind:"specimen",name:"Target",sample_ids:["C","D"]},
      {id:"R",kind:"specimen",name:"Other",sample_ids:["E"]},
    ]},
  } as unknown as Workspace;
  const layout=(s:Sample)=>automaticLayout([first(s)],0,2,false,{plots:new Map([[first(s),1]])});
  const scope=(start:number):ScopeDoc=>{
    const a=w.samples.slice(start,start+2);
    const options={...autoRules,header:"List "+start,selection:{plots:a.map(first)}};
    const pages=a.map(s=>layout(s).pages.flat().map(item=>({...item,ownerId:s.id})));
    return {options,...(manual?{manual:{...layout(a[0]),pages}}:{})};
  };
  const doc=scope(0);
  const saved=presentationFor(w,{scopeReports:archiveBook(w,new Map([["P",doc],["Q",scope(2)]]))});
  const layouts=new Map(w.samples.map(s=>[s.id,layout(s)]));
  const read=(key:string)=>readSpecimenBundle(w,key,id=>{
    const s=w.samples.find(s=>s.id===id)!;
    return captureBundle(w,id,layouts.get(s.id),{...sampleRules,selection:{plots:[first(s)]}}, new Map(),false);
  },()=>doc,false);
  const clip=bindSpecimenBundle({name:"Source",source:"P",samples:[{},{}]} as SpecimenClip,read);
  const pair=[{id:"D",index:"0"},{id:"C",index:"1"}];
  const source=read("P");
  const plan=(pairs=pair)=>specimenAssignments(w,clip,source,pairs,new Map(),false);
  const next=structuredClone(w);
  for(const s of next.samples.slice(2))s.plots[0].id=s.id+"2";
  return {w,clip,next,read,plan,pair,saved,doc,source};
}
for(const manual of [true,false])test("Specimen bundle binds reversed "+(manual?"manual":"automatic")+" reports to new identities",()=>{
  const {w,plan,next,saved,source}=fixture(manual);
  const snapshot=JSON.stringify(saved);
  const {presentation,rows,specimens}=specimenPresentation(w,next,saved,source,plan(),false);
  assert.equal(rows.length,2);
  assert.equal(specimens,1);
  const {docs,skipped}=readBook(next,presentation.scopeReports);
  assert.equal(skipped,0);
  const d=docs.get("Q")!;
  assert.equal(d.options.header,"List 0");
  assert.deepEqual(d.options.selection?.plots,[first(next.samples[3]),first(next.samples[2])]);
  assert.equal(!!d.manual,manual);
  if(manual)assert.deepEqual(d.manual?.pages.map(p=>p[0].ownerId),["D","C"]);
  const reports=readReports(next,presentation.reports);
  assert.equal(reports.skipped,0);
  for(const s of next.samples.slice(2,4)){
    assert.deepEqual(docs.get(sampleOptionKey(s.id))?.options.selection?.plots,[first(s)]);
    assert.equal(reports.docs.get(s.id)?.pages[0].find(p=>p.kind==="plot")?.text,first(s));
  }
  assert.equal(snapshot,JSON.stringify(saved));
});
test("Specimen bundle refuses missing, duplicate, stale or ambiguous owners",()=>{
  const {w,source,clip,next,saved,plan,pair,read,doc}=fixture();
  const snapshot=JSON.stringify(saved);
  assert.throws(()=>plan(pair.slice(1)));
  assert.throws(()=>plan([...pair,pair[0]]));
  assert.throws(()=>plan([{id:"A",index:"1"}]));
  assert.throws(()=>plan([{id:"E",index:""}]));
  const duplicate=plan(pair.map(p=>({...p,index:"0"})));
  assert.throws(()=>specimenPresentation(w,next,saved,source,duplicate,false),/corresponding target/);
  doc.options={...doc.options,header:"Changed"};
  assert.throws(()=>specimenAssignments(w,clip,read("P"),pair,new Map(),false),/changed/);
  assert.equal(snapshot,JSON.stringify(saved));
});
test("Specimen bundle refuses unrelated file report dependencies and invalid late plot IDs",()=>{
  const {w,source,next,saved,plan,doc}=fixture();
  const linked={...saved!,scopeReports:archiveBook(w,new Map([["@file",{options:{...autoRules,selection:{plots:[first(w.samples[2])]}}}]]))};
  assert.throws(()=>specimenPresentation(w,next,linked,source,plan(),false),/target plots/);
  next.samples[3].plots[0].name="Another";
  assert.throws(()=>specimenPresentation(w,next,saved,source,plan(),false));
  assert.equal(doc.options.header,"List 0");
});

test("Automatic sample rules replace old manual pages and remain linked to the assigned recipient",()=>{
  const {w,next}=fixture();
  const [a,b,c,d]=w.samples;
  const targets=[c.id,d.id];
  w.plot_views=w.samples.flatMap(s=>s.plots.map(p=>({
    id:p.id,sample_id:s.id,data:{sample_id:s.id,plot_id:p.id,available:true},gates:[],
  }))) as unknown as Workspace["plot_views"];
  const previous=new Map([b,c,d].map(s=>[s.id,automaticLayout([first(s)],0,2,false)]));
  const saved=presentationFor(w,{reports:archiveReports(w,previous)});
  const initial=JSON.stringify(saved);
  const rules={...sampleRules,selection:{plots:[first(a)]}};
  const bundle=captureBundle(w,a.id,undefined,rules,new Map(),false);
  assert.equal(bundle.automatic,true);
  const output=bundlePresentation(w,next,saved,bundle,targets,false);
  const reports=readReports(next,output.reports);
  assert.equal(reports.skipped,0);
  assert.deepEqual([...reports.docs.keys()],[b.id]);
  const {docs,skipped}=readBook(next,output.scopeReports);
  assert.equal(skipped,0);
  for(const target of next.samples.slice(2,4)){
    const row=docs.get(sampleOptionKey(target.id));
    assert.ok(row && !row.manual);
    assert.deepEqual(row?.options.selection?.plots,[first(target)]);
  }
  assert.equal(JSON.stringify(saved),initial);
});

test("Automatic preview still validates source links before replacing a recipient",()=>{
  const {w,next}=fixture();
  const [a,,c]=w.samples;
  w.plot_views=[{id:a.plots[0].id,sample_id:a.id,data:{available:true},gates:[]}] as unknown as Workspace["plot_views"];
  const bundle=captureBundle(w,a.id,undefined,sampleRules,new Map(),false);
  next.samples[2].plots=[];
  assert.throws(()=>bundlePresentation(w,next,undefined,bundle,[c.id],false),/plot visibility/);
});
