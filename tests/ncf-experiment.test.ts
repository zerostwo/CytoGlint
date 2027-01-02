import assert from "node:assert/strict";
import {test} from "node:test";
import {experimentPlan, rawDestinations, type NcfExperiment} from "../src/ncf-experiment.ts";
import {ncfOpening,rawCapacity} from "../src/ncf-opening.ts";
import {rawInventory} from "../src/raw-inventory.ts";
import type {Snapshot} from "../src/ncf-data.ts";

const samples=["4","7","2"].map(id=>({id,sc:"10"+id,name:"Repeat",events:5}));
const file={samples,id:"test",path:"test.ncf",digest:"source",size:10,folder:"",modified:"",online:1,version:"1",cached:true};
const source:NcfExperiment={file, tube:samples[2], edits:[], specimens:samples.map((s,i)=>({
  ...s,groupId:i===1?"2":"1",group:"Group/A",
}))};

test("bind the full roster by SD and SC, not row numbers or duplicate names",()=>{
  const plan=experimentPlan(source,false);
  assert.deepEqual(plan.paths,[["Group A"],["Group A (2)"],["Group A"]]);
  assert.deepEqual(plan.records.map(r=>r.row.id),["4","7","2"]);
  assert.equal(plan.start,2);
  assert.throws(()=>experimentPlan({...source,specimens:[{...source.specimens![0],sc:"stale"}]},true));
});

test("keep invalid and ambiguous acquisitions out of the import, retain explicit group metadata",()=>{
  const extra=[{id:"9",events:0,error:"broken"},samples[1]];
  const plan=experimentPlan({...source,file:{...file,samples:[...extra,...samples]}, specimens:[],
    edits:[{id:file.id,sample:"4",data:{group:"Controls"},owner:"test",rev:1,stamp:1}]},false);
  assert.deepEqual(plan.paths,[["Controls"],["Ungrouped"]]);
  assert.equal(plan.start,1);
  assert.throws(()=>experimentPlan({...source,file:{...file,samples:[...samples,source.tube]}},false));
});

test("retain saved analysis only with a complete, matching source",()=>{
  const review={sha:file.digest,samples:[...source.specimens!].reverse().map(s=>({...s,spec:{}}))} as unknown as Snapshot;
  const plan=experimentPlan({...source,review},true);
  assert.deepEqual(plan.records.map(r=>r.analysis?.id),["4","7","2"]);
  assert.throws(()=>experimentPlan({...source,review:{...review,sha:"changed"}},false));
  assert.throws(()=>experimentPlan({...source,review:{...review,samples:review.samples.slice(1)}},false));
  assert.throws(()=>experimentPlan({...source,review:{...review,samples:review.samples.map(r=>({...r,events:6}))}},false));
});

test("large experiments open by well, small experiments can opt in, and an unavailable SD does not count",()=>{
  const row={events:3_000_000,channels:["X","Y"]};
  const plate=Array(96).fill(row);
  assert.deepEqual(ncfOpening(plate,8),{onDemand:true,canCombine:false});
  assert.deepEqual(ncfOpening(plate.slice(0,6),8),{onDemand:false,canCombine:true});
  assert.deepEqual(ncfOpening(plate.slice(0,6),4),{onDemand:true,canCombine:true});
  assert.equal(ncfOpening([row,row],8,true).onDemand,true);
  assert.equal(ncfOpening([row,{...row,error:"missing"}],4,true).onDemand,false);
  assert.equal(ncfOpening([row,{events:1}],8).canCombine,false);
  assert.equal(ncfOpening(Array(150).fill({...row,events:10}),8).onDemand,true);
});

test("raw on-demand opening honors the selected SD and does not stage a partial saved analysis",()=>{
  const plan=experimentPlan({...source,selectedOnly:true},false);
  assert.deepEqual(plan.records.map(r=>r.row.id),["2"]);
  assert.deepEqual(plan.paths,[["Group A"]]);
  const pending=rawDestinations(plan.groups);
  const node={kind:"specimen" as const,control:null,name:"Renamed",id:"v7",sample_ids:["s2"],parent_id:null};
  pending.bind("2","s2",{experiment_hierarchy:{name:"NCF",nodes:[node]}});
  assert.deepEqual(pending.target("4",false),{group:"Group A",specimen_id:"v7"});
  assert.deepEqual(pending.target("7",false),{group:"Group A (2)",specimen_id:undefined});
  assert.deepEqual(rawDestinations().target("4",true),{group:"未分组",specimen_id:undefined});
  assert.equal(plan.start,0);
  assert.equal(file.samples.length,3);
  const review={sha:file.digest,samples:source.specimens!.map(s=>({...s,spec:{}}))} as unknown as Snapshot;
  assert.equal(experimentPlan({...source,review,selectedOnly:true},false).records.length,3);
});

test("raw bulk loading stops before exceeding the device budget and keeps all SD identifiers",()=>{
  const list={...file,samples:samples.map(row=>({...row,events:12_000_000,channels:["X","Y"]}))};
  const inventory=rawInventory(list,new Map([["test/7","s1"]]),[{id:file.id,sample:"7",sha:file.digest}],
    {samples:[{id:"s1"}]});
  assert.deepEqual(rawCapacity(inventory,4).batch.map(t=>t.id),["4"]);
  assert.deepEqual(rawCapacity(inventory,8).batch.map(t=>t.id),["4","2"]);
  assert.equal(rawCapacity(inventory,4).fits({...list.samples[0],events:20_000_000}),false);
  assert.deepEqual(inventory.rows.map(row=>row.tube.id),["4","7","2"]);
});
