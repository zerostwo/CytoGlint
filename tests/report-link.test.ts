import { test } from "node:test";
import assert from "node:assert/strict";
import { reportItem } from "../src/report-layout.ts";
import { exportReportObjects, importReportObjects, reportObjectSlots } from "../src/report-transfer.ts";
import { choicesFor, type LinkTarget } from "../src/report-link.ts";
import type { Sample } from "../src/types";
const sample = (id:string) => ({
  id, channels:[{name:"DNA",label:"Blue"}],plots:[],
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
function portable() {
  const curve=reportItem("fit",{text:fit("a").key,columns:["rms"]});
  const panel=reportItem("table",{text:"",table:table("a").binding,columns:["private-key-a"]});
  return exportReportObjects({rows:[[curve,panel],[],[{...panel,start:2}]],first:curve.id,page:0},
    false,sample("a"),false,[fit("a"),table("a")]);
}

test("linked report objects share slots across pages and never carry session, binding or field IDs",()=>{
  const raw=portable();
  assert.doesNotMatch(raw,/private|scope|uid|ownerId|settings/);
  const slots=reportObjectSlots(raw,false);
  assert.equal(slots.length,2);
  const target=[fit("b"),table("b")];
  const opts=choicesFor(slots,[...target,fit("c")]);
  assert.deepEqual(opts.map(o=>o.length),[2,1]);
  const pick=importReportObjects(raw,sample("b"),false,target);
  assert.equal(pick.rows[0][0].text,fit("b").key);
  assert.deepEqual(pick.rows[0][0].columns,["rms"]);
  for(const item of [pick.rows[0][1],pick.rows[2][0]]){
    assert.deepEqual(item.table,table("b").binding);
    assert.deepEqual(item.columns,["private-key-b"]);
  }
  assert.equal(pick.rows[2][0].start,2);
});

test("an explicit target cannot bypass channel, gate, model, availability or table checks",()=>{
  const raw=portable(), b=sample("b");
  for(const patch of [{parameter:"CFSE"},{marker:"Other"},{path:["All","Alive"]},{model:"djf-sync"},{model:"watson"}]){
    const f=fit("b");Object.assign(f.description,patch);
    assert.throws(()=>importReportObjects(raw,b,true,[f,table("b")]));
  }
  for(const patch of [{metric:"mean"},{saved:true},{mode:"gates"}]){
    const t=table("b");Object.assign(t.description,patch);
    assert.throws(()=>importReportObjects(raw,b,true,[fit("b"),t]));
  }
  const t=table("b");
  t.fields.push({id:"conflicting",title:"Total events"});
  assert.throws(()=>importReportObjects(raw,b,true,[fit("b"),t]));
  assert.throws(()=>importReportObjects(raw,b,true,[fit("b")]));
  assert.throws(()=>importReportObjects(raw,b,true,[fit("a"),table("b")]));
  b.gates[0].available=false;
  assert.throws(()=>importReportObjects(raw,b,true,[fit("b"),table("b")]));
});

test("malformed, project-specific, mixed-version or aliased report links cannot partially bind",()=>{
  const raw=portable(), targets=[fit("b"),table("b")];
  for(const replace of [
    {text:fit("a").key},{table:table("a").binding},{ownerId:"a"},{columns:["absent"]},
    {link:99},{link:null},{link:1},{link:"0"}
  ]){
    const doc=JSON.parse(raw);Object.assign(doc.pages[0][0],replace);
    assert.throws(()=>importReportObjects(JSON.stringify(doc),sample("b"),false,targets));
  }
  const doc=JSON.parse(raw);
  doc.links.push(doc.links[1]);doc.pages[2][0].link=2;
  assert.throws(()=>importReportObjects(JSON.stringify(doc),sample("b"),true,[...targets,table("b")]));
  assert.throws(()=>importReportObjects(raw.replace("-v2","-v1"),sample("b"),false,targets));
  const corrupted=JSON.parse(raw);corrupted.links[1].values=[100,120];
  assert.throws(()=>reportObjectSlots(JSON.stringify(corrupted),true));
});
