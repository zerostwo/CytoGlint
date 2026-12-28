import test from "node:test";
import assert from "node:assert/strict";
import { sampleSequence } from "../src/sample-sequence.ts";
import { archivePlatePlans, readUnplaced, type BlankRow } from "../src/plate-plans.ts";
import type { Workspace } from "../src/types";

const plan: BlankRow={
  id:"blank",name:"Tube 4",unplaced:true,specimen_id:"alpha",
  follow:{source:"A",matrix:true,report:false,skipGroup:true},
};
function state(active_id:string) {
  return {
    active_id,
    samples:["A","B","C"].map(id=>({id})),
    experiment_hierarchy:{nodes:[
      {kind:"group",id:"g",name:"Group",parent_id:null,sample_ids:[]},
      {kind:"specimen",id:"beta",name:"Beta",parent_id:"g",sample_ids:["C","B"]},
      {kind:"specimen",id:"alpha",name:"Alpha",parent_id:null,sample_ids:["A"]},
    ]},
  } as unknown as Workspace;
}
test("Use the displayed hierarchy rather than acquisition order",()=>{
  const w=state("B");
  const s=sampleSequence(w,[plan]);
  assert.deepEqual(s.order.map(r=>r.sample.id),["C","B","A"]);
  assert.equal(s.index,1);
  assert.equal(s.order[0].path,"Group / Beta");
  assert.deepEqual(s.next,s.order[2]);
  assert.equal(s.specimen?.id,"beta");
  assert.deepEqual(sampleSequence(state("A"),[plan]).next,{empty:plan});
  assert.equal(sampleSequence(state("A")).next,undefined);
});
test("Control specimens and deleted owners never become default destinations",()=>{
  const w=state("A");
  Object.assign(w.experiment_hierarchy!.nodes[2],{control:{kind:"ordinary"}});
  assert.equal(sampleSequence(w,[plan]).specimen,undefined);
  const orphan={...plan,specimen_id:"deleted"};
  assert.deepEqual(sampleSequence(state("A"),[orphan]).next,{empty:orphan});
  assert.equal(sampleSequence(state("unbound")).next,undefined);
});
test("Plan transfer options persist without copying events, reports or matrices",()=>{
  const stored=archivePlatePlans([plan])!;
  assert.deepEqual(readUnplaced(stored),[plan]);
  const restored=(follow:unknown)=>readUnplaced({...stored,rows:[{...plan,follow}]});
  for (const v of [null,{},true,{...plan.follow,source:""},{...plan.follow,report:"yes"},
    {...plan.follow,import:[123]},{...plan.follow,matrix:{values:[]}}])
    assert.throws(()=>restored(v));
  assert.equal(restored(undefined)[0].follow,undefined);
});
