import assert from "node:assert/strict";
import {test} from "node:test";
import {experimentPlan, type NcfExperiment} from "../src/ncf-experiment.ts";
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
