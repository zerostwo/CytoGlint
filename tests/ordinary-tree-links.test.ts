import test from "node:test";
import assert from "node:assert/strict";
import { checkSpecimenAction, selectedSpecimenAction, specimenAction, specimenScope } from "../src/ordinary-tree-links.ts";
import { transferInput } from "../src/compensation-tree.ts";
import type { Workspace } from "../src/types";
import type { OrdinaryAggregateOpening } from "../src/ordinary-aggregate-draft";

function fixture(published = true) {
  const matrix={parameters:["A","B"],matrix:[[1,.137],[.042,1]]};
  const control={specimen_id:"sp", parameter:"A", status:"valid", error:null};
  const donors=[{...control,sample_id:"d"}];
  const samples=["d","x","y","z","spectral"].map(id=>({
    id,name:"Same name",compensation_state:id==="d"?{method:"compensation"}:null,
    ordinary_control:id==="d"?control:null, fcs_detector_spectral:id==="spectral",
  }));
  return {
    samples,explicit_experiment_hierarchy:true,ordinary_specimens:[
      {id:"sp",config:{node_id:"source",controls:donors},published,aggregate:matrix,donors}],
    experiment_hierarchy:{nodes:[
      {id:"g",parent_id:null,kind:"group",sample_ids:[]},
      {id:"child",parent_id:"g",kind:"group",sample_ids:[]},
      {id:"source",name:"Source",kind:"specimen",parent_id:"g",control:{kind:"ordinary_specimen",specimen_id:"sp"},sample_ids:["d"],scope_enabled:published},
      {id:"targets",kind:"specimen",parent_id:"g",sample_ids:["x","spectral"]},
      {id:"nested",kind:"specimen",parent_id:"child",sample_ids:["y"]},
      {id:"outside",kind:"specimen",parent_id:null,sample_ids:["z"]},
    ]},
  } as unknown as Workspace;
}
function opening(w:Workspace) {
  return {specimen_id:"sp",base:"opaque",model:structuredClone(w.ordinary_specimens![0].aggregate),
    link:w.ordinary_specimens![0].published,can_enable:true} as OrdinaryAggregateOpening;
}

test("aggregate publication targets the enclosing group and descendants only",()=>{
  const w=fixture(false);
  assert.deepEqual(specimenAction(w,"source","publish")!.ids,["x","y"]);
  assert.equal(selectedSpecimenAction(w,["x"]),undefined);
  assert.equal(specimenAction(w,"source","unpublish"),undefined);
  const action=specimenAction(w,"source","publish")!;
  assert.equal(checkSpecimenAction(w,action,opening(w)),true);
  assert.equal(checkSpecimenAction(w,action,{...opening(w),can_enable:false}),false);
  assert.throws(()=>transferInput(w,action,"publish"),/Preview again/);
});

test("remaining and selected targets cannot silently include an outside, already linked or protected sample",()=>{
  const w=fixture();
  w.samples[1].ordinary_source={specimen_id:"sp"};
  assert.deepEqual(specimenScope(w,"source")!.linked,["x"]);
  assert.deepEqual(specimenAction(w,"source","unpublish")!.ids,["x"]);
  assert.deepEqual(specimenAction(w,"source","link")!.ids,["y"]);
  assert.deepEqual(selectedSpecimenAction(w,["y"])!.ids,["y"]);
  for(const ids of [["x"],["z"],[],["y","y"],["y","z"],["y","spectral"],["d"],["missing"]])
    assert.equal(selectedSpecimenAction(w,ids),undefined);
  w.samples[2].compensation_source_id="other";
  assert.equal(selectedSpecimenAction(w,["y"]),undefined);
});

test("stale workspace, source, target, matrix and publication cannot retain an approval",()=>{
  const w=fixture(),a=selectedSpecimenAction(w,["x"])!,o=opening(w);
  assert(checkSpecimenAction(w,a,o));
  assert(!checkSpecimenAction(structuredClone(w),a,o));
  assert(!checkSpecimenAction(w,{...a,ids:["y"]},o));
  assert(!checkSpecimenAction(w,a,{...o,specimen_id:"other"}));
  assert(!checkSpecimenAction(w,a,{...o,link:false}));
  assert(!checkSpecimenAction(w,a,{...o,base:""}));
  w.ordinary_specimens![0].aggregate.matrix[0][1]=.192;
  assert(!checkSpecimenAction(w,a,opening(w)));
});

test("sibling or ancestor publication, invalid donors and missing owners cannot be displaced by a shortcut",()=>{
  for(const parent_id of [null,"g","child"]){
    const w=fixture(false);
    w.experiment_hierarchy!.nodes.push({id:"other",parent_id,kind:"specimen",name:"Other",control:{kind:"ordinary",source_id:"a"},scope_enabled:true,sample_ids:[]});
    assert.equal(specimenAction(w,"source","publish"),undefined);
  }
  const w=fixture(false),owner=w.ordinary_specimens![0];
  owner.donors[0].status="invalid";
  assert.equal(specimenAction(w,"source","publish"),undefined);
  owner.donors[0].status="valid";
  owner.aggregate.matrix[1][0]=NaN;
  assert.equal(specimenAction(w,"source","publish"),undefined);
  w.ordinary_specimens=[];
  assert.equal(specimenScope(w,"source"),undefined);
});

test("unreliable hierarchy and out-of-group linked identities do not expose group actions",()=>{
  const w=fixture();
  w.samples[3].ordinary_source={specimen_id:"sp"};
  assert.equal(specimenScope(w,"source"),undefined);
  w.samples[3].ordinary_source=null;
  w.explicit_experiment_hierarchy=false;
  assert.equal(specimenScope(w,"source"),undefined);
});
