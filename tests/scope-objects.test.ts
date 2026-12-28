import { test } from "node:test";
import assert from "node:assert/strict";
import { reportItem } from "../src/report-layout.ts";
import { exportReportObjects } from "../src/report-transfer.ts";
import { type LinkTarget } from "../src/report-link.ts";
import type { Sample } from "../src/types";
const sample = (id:string) => ({
  id, name:"Tube "+id, channels:[{name:"DNA",label:"Blue"}],plots:[],
  gates:[{id:"g"+id,name:"Alive",parent_id:null}],
} as unknown as Sample);
function fit(id:string) {
  return {kind:"fit",label:"Accepted fit",
    description:{kind:"fit",name:"Cycle "+id,model:"djf",parameter:"DNA",marker:"Blue",path:["Alive"]},
    key:JSON.stringify(["private-session",id,"private-fit-"+id,"g"+id,0,"djf"]),
    fields:[{id:"rms",title:"rms"}]} satisfies LinkTarget;
}
function table(id:string) {
  return {kind:"table",label:"Local view "+id,
    description:{kind:"table",name:"Panel "+id,saved:false,mode:"samples",metric:"count"},
    binding:{saved:false,scope:id.repeat(64),uid:id.repeat(8)+"-abcd-abcd-abcd-123456789012"},
    fields:[{id:"private-key-"+id,title:"Total events"}]} satisfies LinkTarget;
}
import { exportScopeObjects, objectPlan, resolveScopeObjects } from "../src/scope-objects.ts";

const choices=(id:string)=>[fit(id),table(id)];
const curve=(id:string)=>reportItem("fit",{ownerId:id,text:fit(id).key,columns:["rms"]});
const panel=(id:string)=>reportItem("table",{ownerId:id,text:"",table:table(id).binding,columns:["private-key-"+id]});
const members=[sample("c"),sample("d")];
const picks=[{id:"d",links:choices("d")},{id:"c",links:[fit("c")]}];
function bundle(){
  const a=curve("a"), b=curve("b"), t=panel("a");
  const rows=[[b,a,reportItem("box")],[],[t,{...a,start:4}]];
  return exportScopeObjects({rows,first:b.id,page:0},false,[sample("x"),sample("a"),sample("b")],false,s=>choices(s.id));
}
test("scope selection keeps original tube positions, page gaps, mixed order and links without project identities",()=>{
  const raw=bundle();
  assert.doesNotMatch(raw,/ownerId|private|settings|uid|sample_id/);
  const plan=objectPlan(raw,false);
  assert.deepEqual(plan.parts.map(p=>[p.name,p.index,p.slots.length]),[["Tube a",1,2],["Tube b",2,1]]);
  const {rows}=resolveScopeObjects(plan,members,picks,true,false);
  assert.deepEqual(rows.map(page=>page.map(r=>r.ownerId)),[["c","d",undefined],[],["d","d"]]);
  assert.equal(rows[0][0].text,fit("c").key);
  assert.equal(rows[0][1].text,fit("d").key);
  assert.deepEqual(rows[2][0].table,table("d").binding);
  assert.deepEqual(rows[2][0].columns,["private-key-d"]);
  assert.equal(rows[2][1].start,4);
  assert.equal(rows[2][1].text,fit("d").key);
});
test("missing, ambiguous, incompatible and reused owners never give a partial selection",()=>{
  const plan=objectPlan(bundle(),false);
  const apply=(targets:Sample[],select=picks)=>resolveScopeObjects(plan,targets,select,true,false);
  assert.throws(()=>apply(members,[picks[0],{id:"d",links:[fit("d")]}]),/twice/);
  assert.throws(()=>apply([sample("d")]));
  assert.throws(()=>apply([...members,sample("d")]));
  assert.throws(()=>apply(members,[picks[0],{id:"c",links:[fit("b")]}]));
  assert.throws(()=>apply(members,[picks[0],{id:"c",links:[]}]));
  assert.throws(()=>resolveScopeObjects(plan,members,picks,false,false));
  assert.equal(apply(members).rows.length,3);
});
test("scope order cannot hide, duplicate, or substitute rows or accept stale IDs",()=>{
  const raw=bundle();
  for (const mutate of [
    (d:any)=>d.order[0].pop(), (d:any)=>d.order[2].push(1),
    (d:any)=>d.order[0][0]="1", (d:any)=>d.groups[1].index=1,
    (d:any)=>d.groups[0].objects.pages[0][0].ownerId="d",
    (d:any)=>d.groups[0].objects.pages[0][0].matrixRef={},
    (d:any)=>d.order.push([]), (d:any)=>d.extra="stale",
  ]) {
    const d=JSON.parse(raw);mutate(d);
    assert.throws(()=>objectPlan(JSON.stringify(d),false));
  }
});
test("sample and scope selections can cross the boundary with one explicitly matched target",()=>{
  const item=reportItem("text",{text:"{sample} {events}"});
  const raw=exportReportObjects({rows:[[item]],first:item.id,page:0},false,sample("a"),false);
  const assign=[{id:"c",links:[]}];
  const data=resolveScopeObjects(objectPlan(raw,true),members,assign,true,true);
  assert.equal(data.rows[0][0].ownerId,"c");
  const next=objectPlan(exportScopeObjects(data,false,members,true,()=>[]),false);
  const final=resolveScopeObjects(next,[sample("d")],[{id:"d",links:[]}],false,false);
  assert.equal(final.rows[0][0].ownerId,undefined);
  assert.equal(final.rows[0][0].text,item.text);
});
test("file-bound objects, missing tubes and standalone tables never export",()=>{
  for(const row of [reportItem("audit"),{...panel("a"),table:undefined},curve("missing"),
      reportItem("matrix",{ownerId:"a",matrixRef:{} as never})]){
    assert.throws(()=>exportScopeObjects({rows:[[row]],first:row.id,page:0},false,[sample("a")],true,()=>[]));
  }
});
